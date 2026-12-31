// Handouts Archive System Module
// Extracted from app.js for better code organization

(function() {
    'use strict';

    // Storage keys
    const KEEPER_HANDOUTS_KEY = 'coc_keeper_handouts';
    const PLAYER_HANDOUTS_KEY = 'coc_player_handouts';
    const KEEPER_HANDOUT_SCOPE_KEY = 'coc_keeper_handout_scope';
    const PLAYER_HANDOUT_FILTER_KEY = 'coc_player_handout_filter';
    const HANDOUTS_LIBRARY_ROOT_DIR = 'public_html/coc/handouts/library';
    const HANDOUT_ACCESS_FILENAME = '.access';
    const HANDOUT_LOOKUP_RETRY_MS = 30000;
    const HANDOUT_DIRECT_UPLOAD_MAX_BASE64_LEN = 180000;
    const HANDOUT_CHUNK_PART_BASE64_LEN = 120000;
    const HANDOUT_CHUNK_DATAURL_BASE64_MAX_LEN = 1500000;
    const HANDOUT_POPUP_SEEN_KEY = 'coc_handout_popup_seen_v1';
    const HANDOUT_POPUP_SEEN_LIMIT = 250;
    const HANDOUT_IMG_PREFIX = 'coc_handout_img_';
    const HANDOUT_DATA_PREFIX = 'coc_handout_data_';
    const HANDOUT_IMG_MIGRATION_FLAG = 'coc_handout_img_migration_v1_done';
    const KEEPER_HANDOUTS_CHANNEL = 'keeper-handouts';
    let keeperHandoutSnapshotRevision = 0;

    function broadcastKeeperHandoutsChannel() {
        if (typeof window.broadcastToIpcChannel !== 'function') return;
        try {
            const revision = ++keeperHandoutSnapshotRevision;
            const payload = {
                type: 'handouts-update',
                snapshotRevision: revision,
                handouts: loadHandouts(KEEPER_HANDOUTS_KEY, 'keeper')
            };
            const serialized = JSON.stringify(payload);
            const publish = function(data) {
                const result = window.broadcastToIpcChannel(KEEPER_HANDOUTS_CHANNEL, data);
                if (result && result.success === false) throw new Error(result.code || result.error || 'IPC_DELIVERY_FAILED');
                return result;
            };
            if (serialized.length <= 12000) return publish(payload);

            // Small text parts also accommodate legacy inline media without raising IPC's 64 KiB limit.
            const partSize = 8000;
            const partCount = Math.ceil(serialized.length / partSize);
            if (partCount > 4096) throw new Error('HANDOUT_ARCHIVE_UPDATE_TOO_LARGE');
            for (let index = 0; index < partCount; index++) {
                publish({ type: 'handouts-update-part', snapshotRevision: revision,
                    partIndex: index, partCount: partCount,
                    text: serialized.slice(index * partSize, (index + 1) * partSize) });
            }
        } catch (error) {
            console.warn('[handouts] Archive update failed:', error.message);
            if (typeof window.showExperienceNotification === 'function') {
                window.showExperienceNotification('Handout archive refresh failed: ' + error.message, '#f44336', 'white', 6000);
            }
            return { success: false, error: error.message };
        }
    }
    window.broadcastKeeperHandoutsChannel = broadcastKeeperHandoutsChannel;

    // Per-handout image storage helpers
    function getHandoutImageData(id) {
        if (!id) return '';
        return appStorage.getItem(HANDOUT_IMG_PREFIX + id) || '';
    }
    function setHandoutImageData(id, data) {
        if (!id) return;
        if (data) { appStorage.setItem(HANDOUT_IMG_PREFIX + id, data); }
        else { appStorage.removeItem(HANDOUT_IMG_PREFIX + id); }
    }
    function getHandoutInlineData(id) {
        if (!id) return '';
        return appStorage.getItem(HANDOUT_DATA_PREFIX + id) || '';
    }
    function setHandoutInlineData(id, data) {
        if (!id) return;
        if (data) { appStorage.setItem(HANDOUT_DATA_PREFIX + id, data); }
        else { appStorage.removeItem(HANDOUT_DATA_PREFIX + id); }
    }
    function clearHandoutImageKeys(id) {
        if (!id) return;
        appStorage.removeItem(HANDOUT_IMG_PREFIX + id);
        appStorage.removeItem(HANDOUT_DATA_PREFIX + id);
    }

    // Current handout being distributed
    let currentHandoutForDistribution = null;

    // Temporary storage for reassembling chunked handouts
    const handoutChunks = {};
    const handoutLookupPromiseByKey = {};
    const handoutLookupTimeByKey = {};
    const handoutTextPreviewCache = {};
    const handoutChunkedDataUrlCache = {};
    const handoutChunkedDataUrlPromiseByKey = {};
    const handoutLinkedBlobUrlCache = {};
    const handoutLinkedBlobUrlPromiseByKey = {};

    // Track manually added recipients
    let manualRecipients = [];

    function buildHandoutUrlDebugSnapshot(handout, stage, urls, extra) {
        const safeHandout = handout || {};
        const snapshot = {
            timestamp: new Date().toISOString(),
            stage: (stage || '').toString(),
            handout: {
                id: (safeHandout.id || '').toString(),
                name: (safeHandout.name || '').toString(),
                storageMode: normalizeHandoutStorageMode(safeHandout.storageMode, ''),
                loginUsername: sanitizeAccessUsername(safeHandout.loginUsername || ''),
                serverPath: normalizeRelativePath(safeHandout.serverPath || safeHandout.filePath || ''),
                serverOrigin: sanitizeOrigin(safeHandout.serverOrigin || ''),
                fileUrl: sanitizePublicFileUrl(safeHandout.fileUrl || safeHandout.publicUrl || '')
            },
            candidateUrls: Array.isArray(urls) ? urls.slice() : [],
            extra: extra || {}
        };
        window.cocHandoutUrlDebug = snapshot;
        window.cocHandoutUrlCandidates = snapshot.candidateUrls.slice();
        return snapshot;
    }

    function logHandoutUrlDebug(handout, stage, urls, extra) {
        const snapshot = buildHandoutUrlDebugSnapshot(handout, stage, urls, extra);
        try {
        } catch (e) {
            // Debug logging should never break handout flow.
        }
        return snapshot;
    }

    function showHandoutUrlDebugDialog() {
        const snapshot = window.cocHandoutUrlDebug || null;
        const message = snapshot
            ? JSON.stringify(snapshot, null, 2)
            : 'No handout URL debug snapshot yet.';
        alert(message);
    }

    function loadSeenHandoutPopupKeys() {
        try {
            const raw = appStorage.getItem(HANDOUT_POPUP_SEEN_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            if (!Array.isArray(parsed)) return [];
            return parsed.map(v => (v || '').toString()).filter(Boolean);
        } catch (e) {
            return [];
        }
    }

    function saveSeenHandoutPopupKeys(keys) {
        try {
            appStorage.setItem(HANDOUT_POPUP_SEEN_KEY, JSON.stringify(keys || []));
        } catch (e) {
            // Best effort only.
        }
    }

    function buildHandoutPopupDedupKey(handout) {
        if (!handout || typeof handout !== 'object') return '';
        const id = (handout.id || '').toString();
        if (!id) return '';
        const timestamp = parseInt(handout.timestamp || handout.uploadedAt || 0, 10) || 0;
        const mode = normalizeHandoutStorageMode(handout.storageMode, '');
        const serverPath = normalizeRelativePath(handout.serverPath || handout.filePath || '');
        const fileUrl = sanitizePublicFileUrl(handout.fileUrl || handout.publicUrl || '');
        const inlineHint = (handout.inlineData || handout.imageData || '').toString().length;
        return `${id}|${timestamp}|${mode}|${serverPath}|${fileUrl}|${inlineHint}`;
    }

    function hasSeenHandoutPopup(key) {
        const dedupKey = (key || '').toString();
        if (!dedupKey) return false;
        const keys = loadSeenHandoutPopupKeys();
        return keys.includes(dedupKey);
    }

    function markSeenHandoutPopup(key) {
        const dedupKey = (key || '').toString();
        if (!dedupKey) return;
        const keys = loadSeenHandoutPopupKeys();
        if (keys.includes(dedupKey)) return;
        keys.push(dedupKey);
        if (keys.length > HANDOUT_POPUP_SEEN_LIMIT) {
            keys.splice(0, keys.length - HANDOUT_POPUP_SEEN_LIMIT);
        }
        saveSeenHandoutPopupKeys(keys);
    }

    function normalizeRelativePath(path) {
        const normalized = (path || '').toString().replace(/\\/g, '/').replace(/^\/+/, '');
        if (!normalized || normalized.includes('..')) return '';
        return normalized;
    }

    function formatHandoutUploadErrorMessage(error) {
        const raw = ((error && error.message) ? error.message : (error || '')).toString();
        const plain = raw
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&quot;/gi, '"')
            .replace(/&amp;/gi, '&')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/\s+/g, ' ')
            .trim();
        const upper = plain.toUpperCase();

        if (!plain) return 'Server upload failed.';
        if (upper.includes('UPLOAD_TOO_LARGE') || upper.includes('UPLOAD TOO LARGE') || upper.includes('TOO LARGE') || upper.includes('PAYLOAD TOO LARGE') || upper.includes('413')) {
            return 'Upload too large for server limit (chunking is disabled).';
        }
        if (upper.includes('QUOTA_EXCEEDED') || upper.includes('QUOTA')) {
            return 'Server quota exceeded.';
        }
        if (upper.includes('NOT_LOGGED_IN') || upper.includes('401')) {
            return 'Please log in to the server.';
        }
        return plain;
    }

    function sanitizePathSegment(value, maxLen = 64) {
        const safe = (value || '')
            .toString()
            .trim()
            .replace(/[^a-zA-Z0-9._-]/g, '_')
            .replace(/_+/g, '_')
            .replace(/^_+|_+$/g, '');
        if (!safe) return 'unknown';
        return safe.substring(0, maxLen);
    }

    function sanitizeDisplayScope(value, fallbackLabel) {
        const raw = (value || '').toString().trim();
        return raw || fallbackLabel;
    }

    function sanitizeAccessUsername(value) {
        let raw = (value || '').toString().trim();
        if (!raw) return '';

        // Strip transport/status prefixes.
        raw = raw.replace(/^OK:\s*/i, '').replace(/^OK\s+/i, '');
        if (/^OK[a-z]/.test(raw)) {
            raw = raw.substring(2);
        }

        // Normalize role-decorated username tokens from server responses.
        // Examples: "testkeeper:GM", "GM:testkeeper", "testkeeper GM", "testkeeper-GM".
        const roleSuffixMatch = raw.match(/^([A-Za-z0-9._-]+)\s*(?:[:|\/\\]|[\s_-]+)\s*(GM|SL|PLAYER)\s*$/i);
        if (roleSuffixMatch && roleSuffixMatch[1]) {
            raw = roleSuffixMatch[1];
        } else {
            const rolePrefixMatch = raw.match(/^(GM|SL|PLAYER)\s*(?:[:|\/\\]|[\s_-]+)\s*([A-Za-z0-9._-]+)\s*$/i);
            if (rolePrefixMatch && rolePrefixMatch[2]) {
                raw = rolePrefixMatch[2];
            }
        }

        // Handle compact self-token like "testkeeperGM" by comparing to stored login.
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

    function sanitizeOrigin(value) {
        const raw = (value || '').toString().trim();
        if (!raw) return '';
        try {
            return new URL(raw, window.location.href).origin;
        } catch (e) {
            return '';
        }
    }

    function sanitizePublicFileUrl(value) {
        const raw = (value || '').toString().trim();
        if (!raw) return '';
        try {
            const parsed = new URL(raw, window.location.href);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
            return parsed.toString();
        } catch (e) {
            return '';
        }
    }

    function appendUrlVersionToken(fileUrl, token) {
        const safeUrl = sanitizePublicFileUrl(fileUrl);
        if (!safeUrl) return '';
        try {
            const parsed = new URL(safeUrl, window.location.href);
            parsed.searchParams.set('v', (token || Date.now()).toString());
            return parsed.toString();
        } catch (e) {
            return safeUrl;
        }
    }

    function uniqueValues(values) {
        const set = new Set();
        const out = [];
        (values || []).forEach((value) => {
            const key = (value || '').toString().trim();
            if (!key || set.has(key)) return;
            set.add(key);
            out.push(key);
        });
        return out;
    }

    function swapCommonLocalPort(originValue) {
        const safeOrigin = sanitizeOrigin(originValue);
        if (!safeOrigin) return '';
        try {
            const parsed = new URL(safeOrigin, window.location.href);
            const currentPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
            if (currentPort === '18081') {
                parsed.port = '18082';
                return parsed.origin;
            }
            if (currentPort === '18082') {
                parsed.port = '18081';
                return parsed.origin;
            }
            return '';
        } catch (e) {
            return '';
        }
    }

    function utf8ToBase64(str) {
        try {
            return btoa(unescape(encodeURIComponent(str || '')));
        } catch (e) {
            return '';
        }
    }

    function base64ToUtf8(str) {
        const compact = (str || '').toString().replace(/\s+/g, '');
        if (!compact) return '';
        try {
            const binary = atob(compact);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            try {
                return new TextDecoder('utf-8').decode(bytes);
            } catch (decodeErr) {
                return '';
            }
        } catch (e) {
            return '';
        }
    }

    function looksLikeBase64Text(str) {
        const compact = (str || '').toString().replace(/\s+/g, '');
        if (!compact) return false;
        return /^[A-Za-z0-9+/=]+$/.test(compact);
    }

    function normalizeChunkPartPayload(partText) {
        const compact = (partText || '').toString().replace(/\s+/g, '');
        if (!compact) return '';

        const decoded = base64ToUtf8(compact).replace(/\s+/g, '');
        // Support both storage variants:
        // 1) file content is chunk-base64 directly
        // 2) file content is base64( chunk-base64 )
        if (decoded && looksLikeBase64Text(decoded)) {
            return decoded;
        }
        return compact;
    }

    function base64ChunkToUint8Array(base64Chunk) {
        const compact = (base64Chunk || '').toString().replace(/\s+/g, '');
        if (!compact) return new Uint8Array(0);
        const padLen = (4 - (compact.length % 4)) % 4;
        const padded = compact + '='.repeat(padLen);
        const binary = atob(padded);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }

    function arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        const chunkSize = 8192;
        const parts = [];
        for (let i = 0; i < bytes.length; i += chunkSize) {
            const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
            parts.push(String.fromCharCode.apply(null, chunk));
        }
        return btoa(parts.join(''));
    }

    function getServerOrigin() {
        // Public user files for this client should be resolved against the page origin,
        // not API-rerouted keeper origin used for GM API calls.
        return window.location.origin;
    }

    function getHandoutCommServerURL() {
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

    function toPublicWebPath(path) {
        const normalized = normalizeRelativePath(path);
        if (!normalized) return '';
        return normalized.startsWith('public_html/') ? normalized.substring(12) : normalized;
    }

    function buildPublicHandoutUrl(loginUsername, relativePath, token, originOverride) {
        const safeLogin = sanitizeAccessUsername(loginUsername);
        const publicPath = toPublicWebPath(relativePath);
        if (!safeLogin || !publicPath) return '';
        const encodedPath = publicPath
            .split('/')
            .filter(Boolean)
            .map(segment => encodeURIComponent(segment))
            .join('/');
        if (!encodedPath) return '';
        const origin = sanitizeOrigin(originOverride) || getServerOrigin();
        const t = token || Date.now();
        return `${origin}/~${encodeURIComponent(safeLogin)}/${encodedPath}?v=${encodeURIComponent(t.toString())}`;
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

        return sanitizeAccessUsername(login);
    }

    function getSessionNameForLookup() {
        const current = (typeof window.getPlayerName === 'function' ? window.getPlayerName() : '').toString().trim();
        if (current && current !== 'Investigator' && current !== 'Player') {
            return current;
        }
        const nameField = document.getElementById('name');
        const rawName = (nameField && typeof nameField.value === 'string') ? nameField.value.trim() : '';
        if (!rawName) return '';
        return rawName.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_]/g, '');
    }

    function normalizeHandoutSessionName(value) {
        if (value == null) return '';
        return String(value).trim();
    }

    function isKeeperSessionIdentity(sessionName) {
        const normalized = normalizeHandoutSessionName(sessionName);
        if (!normalized) return false;
        if (typeof window.isKeeperChatIdentity === 'function') {
            return !!window.isKeeperChatIdentity(normalized);
        }
        const upper = normalized.toUpperCase();
        return upper === 'SL' || upper === 'KEEPER';
    }

    function resolveHandoutRecipientTargetSession(sessionName) {
        const normalized = normalizeHandoutSessionName(sessionName);
        if (!normalized) return '';
        if (typeof window.getChatRecipientTargetSession === 'function') {
            return normalizeHandoutSessionName(window.getChatRecipientTargetSession(normalized));
        }
        return isKeeperSessionIdentity(normalized) ? 'SL' : normalized;
    }

    function resolveHandoutParticipantDisplayName(sessionName) {
        const normalized = normalizeHandoutSessionName(sessionName);
        if (!normalized) return 'Unknown';
        if (typeof window.getChatParticipantDisplayName === 'function') {
            const display = window.getChatParticipantDisplayName(normalized);
            if (display && String(display).trim()) return String(display).trim();
        }
        if (isKeeperSessionIdentity(normalized)) return 'Keeper';
        if (typeof window.getDisplayNameFromSessionId === 'function') {
            const mapped = window.getDisplayNameFromSessionId(normalized);
            if (mapped && String(mapped).trim()) return String(mapped).trim();
        }
        return normalized.replace(/_/g, ' ');
    }

    function shouldHideHandoutRecipient(sessionName) {
        const normalized = normalizeHandoutSessionName(sessionName).toLowerCase();
        const compact = normalized
            .replace(/[\s\-]+/g, '_')
            .replace(/[^a-z0-9_]/g, '');
        return compact.startsWith('investigator') ||
            compact.startsWith('protocol_prob') ||
            compact.startsWith('protocol_probe');
    }

    function buildHandoutSelfRecipientTargetSet() {
        const targets = new Set();
        const keeperMode = typeof window.isKeeperMode === 'function' && window.isKeeperMode();
        if (keeperMode) {
            targets.add('SL');
            try {
                const selfLogin = (appStorage.getItem('coc_login_username') || '').trim();
                if (selfLogin) targets.add(selfLogin.toUpperCase());
            } catch (e) {}
        } else {
            const ownSession = normalizeHandoutSessionName(typeof window.getPlayerName === 'function' ? window.getPlayerName() : '');
            const ownTarget = resolveHandoutRecipientTargetSession(ownSession);
            if (ownTarget) targets.add(ownTarget.toUpperCase());
        }
        return targets;
    }

    function shouldPreferHandoutRecipientEntry(candidate, existing) {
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

    function buildHandoutRecipientDisplayKey(candidate) {
        // Use targetKey (session identity) as the primary key so different players
        // with the same display name are NOT collapsed into one entry.
        const target = normalizeHandoutSessionName(candidate && candidate.targetSession);
        const session = normalizeHandoutSessionName(candidate && candidate.sessionName);
        return (target || session).toLowerCase();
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
        const safeLogin = sanitizeAccessUsername(loginUsername);
        if (!session || !safeLogin) return;
        try {
            appStorage.setItem('coc_session_to_login_' + session, safeLogin);
        } catch (e) {
            // Best effort only.
        }
        if (window.chatUsernameMap && typeof window.chatUsernameMap === 'object') {
            window.chatUsernameMap[session] = safeLogin;
        }
    }

    function parseSessionLoginFromWhoResponse(responseText, targetSessionName) {
        if (!responseText || responseText === 'OK') return '';
        const targetSession = (targetSessionName || '').toString().trim().toUpperCase();
        if (!targetSession) return '';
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
            if (login && login !== '-') return login;
        }
        return '';
    }

    function parseHandoutWhoRows(responseText) {
        if (!responseText || responseText === 'OK') return [];

        const normalizedWhoText = responseText
            .replace(/<br\s*\/?>/gi, '<BR>')
            .replace(/\r?\n/g, '');
        const responseStartsWithOk = /^\s*OK/i.test(normalizedWhoText);
        const rows = [];

        // Column groups separated by <BR><BR>.
        // CRITICAL: Do NOT filter — empty columns must preserve their index
        // so username always stays at column 5.
        const columns = normalizedWhoText.split('<BR><BR>');
        let colOffset = 0;
        while (colOffset < columns.length && !columns[colOffset].trim()) colOffset++;
        if (columns.length - colOffset >= 5) {
            const names = (columns[colOffset + 0] || '').split('<BR>');
            const status = (columns[colOffset + 2] || '').split('<BR>');
            const usernames = columns.length - colOffset >= 6 ? (columns[colOffset + 5] || '').split('<BR>') : [];

            for (let i = 0; i < names.length; i++) {
                let rawSessionName = (names[i] || '').toString().trim();
                if (responseStartsWithOk && i === 0 && /^OK[a-zA-Z0-9_]/.test(rawSessionName)) {
                    rawSessionName = rawSessionName.substring(2);
                }

                const sessionName = normalizeHandoutSessionName(rawSessionName);
                if (!sessionName) continue;

                let rawLogin = (usernames[i] || '').toString().trim();
                if (responseStartsWithOk && i === 0 && /^OK[a-z]/.test(rawLogin)) {
                    rawLogin = rawLogin.substring(2);
                }
                const loginUsername = sanitizeAccessUsername(rawLogin);
                const online = (status[i] || '0').toString().trim() === '1';

                rows.push({
                    sessionName: sessionName,
                    online: online,
                    loginUsername: loginUsername
                });
            }

            return rows;
        }

        // Legacy fallback format: 5 flat columns concatenated.
        const parts = normalizedWhoText.split('<BR>').filter(v => v && v.trim() !== '');
        const numUsers = Math.floor(parts.length / 5);
        if (numUsers <= 0) return [];

        for (let i = 0; i < numUsers; i++) {
            let rawSessionName = (parts[i] || '').toString().trim();
            if (responseStartsWithOk && i === 0 && /^OK[a-zA-Z0-9_]/.test(rawSessionName)) {
                rawSessionName = rawSessionName.substring(2);
            }

            const sessionName = normalizeHandoutSessionName(rawSessionName);
            if (!sessionName) continue;

            const online = (parts[numUsers * 2 + i] || '0').toString().trim() === '1';
            rows.push({
                sessionName: sessionName,
                online: online,
                loginUsername: ''
            });
        }

        return rows;
    }

    async function fetchLiveHandoutWhoRows() {
        try {
            const requesterSession = normalizeHandoutSessionName(
                getSessionNameForLookup() || getLoginUsername() || ''
            );
            if (!requesterSession) return [];

            // Fetch user list via WebSocket (replaces HTTP kom=U)
            const result = await window.TSimWebSocket.userList(true, { navn: requesterSession });
            const responseText = result && result.data ? result.data : '';
            if (!responseText) return [];

            const rows = parseHandoutWhoRows(responseText);
            if (rows.length === 0) return [];

            rows.forEach((row) => {
                if (!row || !row.sessionName || !row.loginUsername) return;
                cacheSessionLoginUsername(row.sessionName, row.loginUsername);
            });

            return rows;
        } catch (e) {
            return [];
        }
    }

    async function resolveSessionLoginUsername(targetSessionName, requesterSessionName) {
        const targetSession = (targetSessionName || '').toString().trim();
        if (!targetSession) return '';
        const cached = getCachedSessionLoginUsername(targetSession);

        const manager = window.loginManager;
        const game = manager && typeof manager.getActiveGameState === 'function' ? manager.getActiveGameState() : null;
        if (game && game.gameName) {
            const login = manager.getUsername ? manager.getUsername() : '';
            if (!game.verified || !login || String(game.username || '').toUpperCase() !== String(login).toUpperCase()) {
                throw new Error('GAME_CONTEXT_UNVERIFIED');
            }
            const abort = new AbortController();
            const timeout = setTimeout(() => abort.abort(), 4000);
            try {
                const params = new URLSearchParams({ kom: 'GAMEINFO', navn: login, name: game.gameName });
                const response = await fetch('/terning.html?' + params, { credentials: 'same-origin', cache: 'no-store', signal: abort.signal });
                if (!response.ok) throw new Error('GAME_MEMBERS_UNAVAILABLE');
                const fields = {};
                (await response.text()).split('|').forEach(part => {
                    const separator = part.indexOf('=');
                    if (separator > 0) fields[part.slice(0, separator)] = part.slice(separator + 1);
                });
                const current = manager.getActiveGameState();
                if (fields.name !== game.gameName || String(fields.gm || '').toUpperCase() !== String(game.gm).toUpperCase()
                    || !current.verified || current.gameName !== game.gameName || current.sessionEpoch !== game.sessionEpoch) {
                    throw new Error('GAME_CONTEXT_CHANGED');
                }
                const members = [fields.gm];
                String(fields.players || '').split(',').forEach(entry => {
                    const separator = entry.indexOf(':');
                    if (separator > 0 && /^accepted(?:\*|$)/i.test(entry.slice(separator + 1))) members.push(entry.slice(0, separator));
                });
                const target = members.find(member => member && member.toUpperCase() === targetSession.toUpperCase());
                if (!target) throw new Error('GAME_RECIPIENT_NOT_VERIFIED');
                return target;
            } finally { clearTimeout(timeout); }
        }

        const requesterSession = (requesterSessionName || '').toString().trim();
        if (!requesterSession) {
            return cached || '';
        }

        const lookupKey = `${targetSession}|${requesterSession}`;
        const now = Date.now();
        if (handoutLookupPromiseByKey[lookupKey]) {
            return handoutLookupPromiseByKey[lookupKey];
        }
        const lastLookupTime = handoutLookupTimeByKey[lookupKey] || 0;
        if ((now - lastLookupTime) < HANDOUT_LOOKUP_RETRY_MS) {
            return cached || '';
        }
        handoutLookupTimeByKey[lookupKey] = now;

        handoutLookupPromiseByKey[lookupKey] = (async () => {
            try {
                // Fetch user list via WebSocket (replaces HTTP kom=U)
                const result = await window.TSimWebSocket.userList(true, { navn: requesterSession });
                const responseText = result && result.data ? result.data : '';
                if (!responseText) return cached || '';
                const resolvedLogin = parseSessionLoginFromWhoResponse(responseText, targetSession);
                if (resolvedLogin) {
                    cacheSessionLoginUsername(targetSession, resolvedLogin);
                    return resolvedLogin;
                }
                return cached || '';
            } catch (e) {
                return cached || '';
            }
        })();

        try {
            return await handoutLookupPromiseByKey[lookupKey];
        } finally {
            delete handoutLookupPromiseByKey[lookupKey];
        }
    }

    async function ensureDirectoryRecursive(dirPath, fileOptions, confirmedDirectories) {
        const normalized = normalizeRelativePath(dirPath);
        if (!normalized) return;
        if (!window.serverFiles || typeof window.serverFiles.mkdir !== 'function') {
            throw new Error('serverFiles unavailable');
        }
        const parts = normalized.split('/').filter(Boolean);
        let path = '';
        for (let i = 0; i < parts.length; i++) {
            path = path ? `${path}/${parts[i]}` : parts[i];
            const cacheKey = getLoginUsername() + ':' + path;
            if (confirmedDirectories && confirmedDirectories.has(cacheKey)) continue;
            try {
                await window.serverFiles.mkdir(path, fileOptions);
            } catch (e) {
                const msg = (e && e.message ? e.message : String(e || '')).toUpperCase();
                if (!msg.includes('ALREADY_EXISTS')) throw e;
            }
            if (confirmedDirectories) confirmedDirectories.add(cacheKey);
        }
    }

    async function writeAccessFile(dirPath, allowedLogins, fileOptions) {
        if (!window.serverFiles || typeof window.serverFiles.uploadFile !== 'function') {
            throw new Error('serverFiles unavailable');
        }
        const safeLogins = (allowedLogins || [])
            .map(v => sanitizeAccessUsername(v))
            .filter(Boolean);
        if (!safeLogins.length) return false;
        const dedup = Array.from(new Set(safeLogins));
        const allowLines = dedup.map(user => `allow: ${user}`).join('\n');
        const accessText = `# Auto-managed by CoC handouts\n${allowLines}\n`;
        const base64 = utf8ToBase64(accessText);
        if (!base64) return false;
        await window.serverFiles.uploadFile(HANDOUT_ACCESS_FILENAME, base64, dirPath, fileOptions);
        return true;
    }

    function normalizeMimeType(mimeType) {
        return (mimeType || '').toString().toLowerCase().split(';')[0].trim();
    }

    function guessMimeFromFilename(filename) {
        const ext = ((filename || '').split('.').pop() || '').toLowerCase();
        const mimeMap = {
            jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', pjpeg: 'image/jpeg',
            png: 'image/png', apng: 'image/apng', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
            bmp: 'image/bmp', svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff', ico: 'image/x-icon',
            heic: 'image/heic', heif: 'image/heif',
            mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac',
            mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
            txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', html: 'text/html', htm: 'text/html',
            xml: 'application/xml', json: 'application/json', pdf: 'application/pdf'
        };
        return mimeMap[ext] || 'application/octet-stream';
    }

    function extensionFromMimeOrFilename(mimeType, filename) {
        const known = {
            'image/jpeg': 'jpg',
            'image/png': 'png',
            'image/gif': 'gif',
            'image/webp': 'webp',
            'image/avif': 'avif',
            'image/bmp': 'bmp',
            'image/svg+xml': 'svg',
            'image/tiff': 'tiff',
            'image/x-icon': 'ico',
            'image/vnd.microsoft.icon': 'ico',
            'image/heic': 'heic',
            'image/heif': 'heif',
            'image/apng': 'apng',
            'audio/mpeg': 'mp3',
            'audio/wav': 'wav',
            'audio/ogg': 'ogg',
            'audio/mp4': 'm4a',
            'video/mp4': 'mp4',
            'video/webm': 'webm',
            'video/ogg': 'ogv',
            'video/quicktime': 'mov',
            'text/plain': 'txt',
            'text/markdown': 'md',
            'text/csv': 'csv',
            'text/html': 'html',
            'application/json': 'json',
            'application/xml': 'xml',
            'application/javascript': 'js',
            'application/pdf': 'pdf'
        };
        const normalizedMime = normalizeMimeType(mimeType);
        if (known[normalizedMime]) return known[normalizedMime];
        const ext = ((filename || '').split('.').pop() || '').toLowerCase();
        return sanitizePathSegment(ext || 'bin', 8);
    }

    function isImageMime(mimeType, handout) {
        const mime = normalizeMimeType(mimeType || handout && handout.mimeType);
        if (mime.startsWith('image/')) return true;
        const name = (handout && handout.filename) || (handout && handout.name) || '';
        return /\.(png|apng|jpe?g|jfif|pjpeg|gif|webp|avif|bmp|svg|tiff?|ico|heic|heif)$/i.test(name);
    }

    function isSvgMime(mimeType, handout) {
        const mime = normalizeMimeType(mimeType || handout && handout.mimeType);
        if (mime === 'image/svg+xml') return true;
        const name = (handout && handout.filename) || (handout && handout.name) || '';
        return /\.svg$/i.test(name);
    }

    function mimeFromDataUrl(dataUrl) {
        const raw = (dataUrl || '').toString();
        if (!raw.startsWith('data:')) return '';
        const commaIndex = raw.indexOf(',');
        if (commaIndex <= 5) return '';
        const marker = raw.substring(5, commaIndex);
        return normalizeMimeType(marker.split(';')[0]);
    }

    function isVideoMime(mimeType) {
        const mime = (mimeType || '').toLowerCase();
        return mime.startsWith('video/');
    }

    function isAudioMime(mimeType) {
        const mime = (mimeType || '').toLowerCase();
        return mime.startsWith('audio/');
    }

    function isTextLikeMime(mimeType) {
        const mime = (mimeType || '').toLowerCase();
        return mime.startsWith('text/')
            || mime === 'application/json'
            || mime === 'application/xml'
            || mime === 'application/javascript';
    }

    function normalizeHandoutStorageMode(storageMode, fallbackMode = 'legacy-inline') {
        const mode = (storageMode || '').toString().trim().toLowerCase();
        if (mode === 'server-link' || mode === 'server-chunked-link' || mode === 'legacy-inline' || mode === 'local-inline') {
            return mode;
        }
        return fallbackMode;
    }

    function isServerStoredHandout(handout) {
        const mode = normalizeHandoutStorageMode(handout && handout.storageMode, '');
        return mode === 'server-link' || mode === 'server-chunked-link';
    }

    function isServerChunkedHandout(handout) {
        const mode = normalizeHandoutStorageMode(handout && handout.storageMode, '');
        return mode === 'server-chunked-link';
    }

    function buildMediaPlaceholderDataUrl(mimeType) {
        let label = 'FILE';
        if (isImageMime(mimeType)) label = 'IMG';
        else if (isAudioMime(mimeType)) label = 'AUDIO';
        else if (isVideoMime(mimeType)) label = 'VIDEO';
        else if (isTextLikeMime(mimeType)) label = 'TEXT';
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="160"><!--coc-handout-placeholder--><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#4b5563"/><stop offset="100%" stop-color="#111827"/></linearGradient></defs><rect width="100%" height="100%" rx="10" fill="url(#g)"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#f9fafb" font-family="Arial, sans-serif" font-size="26" font-weight="bold">${label}</text></svg>`;
        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }

    function isGeneratedPlaceholderDataUrl(dataUrl) {
        const value = (dataUrl || '').toString();
        if (!value.startsWith('data:image/svg+xml')) return false;
        return value.includes('coc-handout-placeholder')
            || value.includes('linearGradient%20id%3D%22g%22');
    }

    function getHandoutScopeLabel(handout) {
        const campaign = sanitizeDisplayScope(handout && handout.campaign, 'Unsorted');
        const adventure = sanitizeDisplayScope(handout && handout.adventure, 'General');
        const chapter = sanitizeDisplayScope(handout && handout.chapter, 'Main');
        return `${campaign} / ${adventure} / ${chapter}`;
    }

    function nameContext() {
        const state = window.loginManager?.getActiveGameState?.();
        const login = window.loginManager?.getUsername?.();
        if (!state?.verified || !state.gameName || !state.gm || !login || state.username !== login) return null;
        return { game: state.gameName, gm: state.gm, login, epoch: state.sessionEpoch, keeper: state.gm === login };
    }

    function sameContext(ctx) {
        const current = nameContext();
        return current && current.game === ctx.game && current.gm === ctx.gm &&
            current.login === ctx.login && current.epoch === ctx.epoch;
    }

    function matchesOwner(h, ctx, keeper) {
        if (!keeper && !h.fromKeeper) return false;
        if (h.nameGame && h.nameGame !== ctx.game) return false;
        const owner = h.nameOwner || h.loginUsername;
        return owner ? owner === ctx.gm : keeper && !h.distributedTo?.length;
    }

    function archiveChange(h) {
        return { id: h.id, previous: h.name, revision: h.nameRevision || 0,
            legacy: h.nameRevision ? [] : (h.distributedLogins || []).filter(login => login !== h.loginUsername) };
    }

    // Update the slim list directly. A title change must not rewrite any media keys.
    async function nameRequest(ctx, change) {
        if (!sameContext(ctx)) throw new Error('Game changed');
        const response = await fetch('/terning.html/api/handout-names', {
            method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'Content-Type': 'application/json', 'X-TSim-Request': '1' },
            body: JSON.stringify({ ...change, game: ctx.game, gm: ctx.gm }),
            signal: AbortSignal.timeout(15000)
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !Array.isArray(result?.rows)) throw new Error(result?.error || 'Name service unavailable');
        if (!sameContext(ctx)) throw new Error('Game changed');
        const key = ctx.keeper ? KEEPER_HANDOUTS_KEY : PLAYER_HANDOUTS_KEY;
        const list = JSON.parse(appStorage.getItem(key) || '[]');
        const byId = new Map(list.map(h => [h.id, h]));
        const changes = [];
        const migrated = [];
        for (const row of result.rows) {
            const h = byId.get(row.id);
            if (!h || !matchesOwner(h, ctx, ctx.keeper)) continue;
            const freshName = row.revision > (h.nameRevision || 0);
            const freshAlias = !ctx.keeper && row.aliasRevision > (h.aliasRevision || 0);
            if (!freshName && !freshAlias) continue;
            if (!ctx.keeper) {
                if (!h.nameRevision && !row.aliasRevision && row.original && h.name !== row.original) {
                    h.privateName = h.name;
                    migrated.push({ id: h.id, name: h.name });
                }
                if (freshAlias) {
                    h.privateName = row.alias || '';
                    h.aliasRevision = row.aliasRevision;
                }
                if (freshName) h.gmName = row.name;
            }
            h.nameGame = ctx.game;
            h.nameOwner = ctx.gm;
            h.nameRevision = Math.max(row.revision, h.nameRevision || 0);
            h.name = ctx.keeper ? row.name : h.privateName || h.gmName;
            changes.push({ id: h.id, name: h.name, gmName: h.gmName, nameRevision: h.nameRevision });
        }
        if (!changes.length) return;
        appStorage.setItem(key, JSON.stringify(list));
        if (ctx.keeper) {
            if (batch && sending) return; // The queue publishes one complete archive at the end.
            refreshKeeperHandoutsList();
            broadcastKeeperHandoutsChannel();
        } else {
            refreshPlayerHandoutsList();
            for (const item of changes) window.broadcastToIpcChannel?.('player-handouts', { type: 'name-update', item });
            for (const item of migrated) {
                // First verified legacy copy wins. A newer explicit alias always takes precedence.
                await nameRequest(ctx, { action: 'alias', aliasRevision: 0, ...item });
            }
        }
    }

    let nameTimer;
    function scheduleNameSync(game) {
        const ctx = nameContext();
        if (!ctx || (game && ctx.game !== game)) return;
        clearTimeout(nameTimer);
        nameTimer = setTimeout(() => {
            nameRequest(ctx, { action: 'sync' }).catch(error => console.warn('[handouts]', error.message));
        }, 150);
    }
    window.syncHandoutNames = scheduleNameSync;
    for (const event of ['vellumosActiveGameRestored', 'wsConnectionStatusChanged', 'focus']) {
        window.addEventListener(event, () => scheduleNameSync());
    }

    window.renameHandout = async function(id, keeper) {
        const ctx = nameContext();
        const key = keeper ? KEEPER_HANDOUTS_KEY : PLAYER_HANDOUTS_KEY;
        const find = () => JSON.parse(appStorage.getItem(key) || '[]').find(h => h.id === id);
        if (!ctx || keeper !== ctx.keeper) return alert('A verified game is required.');
        try {
            await nameRequest(ctx, { action: 'sync' });
        } catch (error) { return alert(error.message); }
        const h = find();
        if (!h || !matchesOwner(h, ctx, keeper) || (!keeper && !h.nameRevision)) {
            return alert('No verified delivery for this handout. Ask the GM to rename or distribute it first.');
        }
        const dialog = document.createElement('dialog');
        dialog.className = 'handout-name-dialog';
        dialog.innerHTML = '<form><h3>Rename handout</h3><label><span></span>' +
            '<input required maxlength="255" autofocus></label><p></p><div role="alert"></div>' +
            '<footer><button type="button" data-reset>Use GM name</button>' +
            '<button type="button" data-cancel>Cancel</button><button type="submit">Save</button></footer></form>';
        const input = dialog.querySelector('input');
        const reset = dialog.querySelector('[data-reset]');
        dialog.querySelector('span').textContent = keeper ? 'Handout name' : 'My name';
        input.value = h.name;
        reset.hidden = keeper;
        const status = dialog.querySelector('[role=alert]');
        if (!keeper) dialog.querySelector('p').textContent = 'GM name: ' + h.gmName;
        dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
        dialog.onclose = () => dialog.remove();
        dialog.querySelector('form').onsubmit = e => { e.preventDefault(); save(input.value.trim()); };
        reset.onclick = () => save(null);
        async function save(name) {
            if (name === '') { status.textContent = 'Enter a name.'; return; }
            if (!find()) { status.textContent = 'Handout no longer available.'; return; }
            const buttons = dialog.querySelectorAll('button');
            buttons.forEach(b => b.disabled = true);
            try {
                await nameRequest(ctx, keeper ? { ...archiveChange(h), action: 'rename', name }
                    : { action: 'alias', id, name, aliasRevision: h.aliasRevision || 0 });
                dialog.close();
            } catch (error) {
                status.textContent = error.message;
                buttons.forEach(b => b.disabled = false);
                scheduleNameSync();
            }
        }
        document.body.append(dialog);
        dialog.showModal();
        input.select();
    };

    function normalizeHandoutRecord(raw, mode) {
        const source = raw || {};
        const now = Date.now();
        const normalized = {
            id: source.id || (Date.now() + '_' + Math.random().toString(36).substr(2, 9)),
            name: (source.name || source.filename || 'Untitled handout').toString(),
            nameGame: source.nameGame || '',
            nameOwner: source.nameOwner || '',
            gmName: source.gmName || '',
            nameRevision: Number(source.nameRevision) || 0,
            aliasRevision: Number(source.aliasRevision) || 0,
            privateName: source.privateName || '',
            timestamp: parseInt(source.timestamp || source.uploadedAt || now, 10) || now,
            uploadedAt: parseInt(source.uploadedAt || source.timestamp || now, 10) || now,
            fromKeeper: source.fromKeeper !== false,
            campaign: sanitizeDisplayScope(source.campaign, 'Unsorted'),
            adventure: sanitizeDisplayScope(source.adventure, 'General'),
            chapter: sanitizeDisplayScope(source.chapter, 'Main'),
            mimeType: source.mimeType || guessMimeFromFilename(source.filename || source.name),
            filename: source.filename || sanitizePathSegment(source.name || 'asset') + '.' + extensionFromMimeOrFilename(source.mimeType, source.filename || source.name),
            serverPath: source.serverPath || source.filePath || '',
            serverDir: source.serverDir || '',
            serverOrigin: sanitizeOrigin(source.serverOrigin || ''),
            fileUrl: sanitizePublicFileUrl(source.fileUrl || source.publicUrl || source.serverUrl || ''),
            loginUsername: sanitizeAccessUsername(source.loginUsername || ''),
            distributedTo: Array.isArray(source.distributedTo) ? source.distributedTo.slice() : [],
            distributedLogins: Array.isArray(source.distributedLogins) ? source.distributedLogins.slice() : [],
            imageData: source.imageData || '',
            inlineData: source.inlineData
                || ((source.imageData && source.imageData.startsWith('data:') && !isGeneratedPlaceholderDataUrl(source.imageData)) ? source.imageData : ''),
            storageMode: normalizeHandoutStorageMode(source.storageMode, source.serverPath ? 'server-link' : 'legacy-inline')
        };

        if (mode === 'keeper') {
            normalized.fromKeeper = false;
        }
        return normalized;
    }

    function loadHandouts(key, mode) {
        try {
            const stored = appStorage.getItem(key);
            const parsed = stored ? JSON.parse(stored) : [];
            if (!Array.isArray(parsed)) return [];
            return parsed.map(function(item) {
                const record = normalizeHandoutRecord(item, mode);
                const id = record.id;

                // Rehydrate blobs from per-handout keys (new format).
                const img = getHandoutImageData(id);
                const dat = getHandoutInlineData(id);
                if (img) record.imageData = img;
                if (dat) record.inlineData = dat;

                // Legacy-inline: if inlineData still empty but imageData is a real
                // data URL, mirror it so download/export still works.
                if (!record.inlineData && record.imageData &&
                        record.imageData.startsWith('data:') &&
                        !isGeneratedPlaceholderDataUrl(record.imageData)) {
                    record.inlineData = record.imageData;
                }

                // Ensure a display placeholder is present when no imageData.
                if (!record.imageData || record.imageData === '') {
                    record.imageData = buildMediaPlaceholderDataUrl(record.mimeType);
                }

                return record;
            });
        } catch (e) {
            return [];
        }
    }

    function saveHandouts(key, handouts) {
        const value = Array.isArray(handouts) ? handouts : [];

        // Extract image blobs into per-handout keys so the list stays slim.
        const slim = value.map(function(handout) {
            const id = handout && handout.id;
            const copy = Object.assign({}, handout);
            const storageMode = normalizeHandoutStorageMode(copy.storageMode, copy.serverPath ? 'server-link' : 'legacy-inline');
            const isServerLinked = storageMode.indexOf('server-') === 0 && !!(copy.serverPath || copy.filePath || copy.fileUrl);

            if (id) {
                if (isServerLinked) {
                    clearHandoutImageKeys(id);
                } else {
                    // Local-only handouts retain their inline data.
                    const img = (copy.imageData || '').toString();
                    if (img && img.startsWith('data:') && !isGeneratedPlaceholderDataUrl(img)) {
                        setHandoutImageData(id, img);
                    }
                    const dat = (copy.inlineData || '').toString();
                    if (dat && dat.startsWith('data:')) {
                        setHandoutInlineData(id, dat);
                    }
                }
            }

            // Strip blobs from the list record — they live in per-handout keys now.
            copy.imageData = '';
            copy.inlineData = '';
            return copy;
        });

        appStorage.setItem(key, JSON.stringify(slim));
    }

    function getKeeperScopeFromInputs() {
        const campaignInput = document.getElementById('keeperHandoutCampaignInput');
        const adventureInput = document.getElementById('keeperHandoutAdventureInput');
        const chapterInput = document.getElementById('keeperHandoutChapterInput');
        return {
            campaign: sanitizeDisplayScope(campaignInput && campaignInput.value, ''),
            adventure: sanitizeDisplayScope(adventureInput && adventureInput.value, ''),
            chapter: sanitizeDisplayScope(chapterInput && chapterInput.value, '')
        };
    }

    function setKeeperScopeInputs(scope) {
        const normalized = scope || {};
        const campaignInput = document.getElementById('keeperHandoutCampaignInput');
        const adventureInput = document.getElementById('keeperHandoutAdventureInput');
        const chapterInput = document.getElementById('keeperHandoutChapterInput');
        if (campaignInput) campaignInput.value = normalized.campaign || '';
        if (adventureInput) adventureInput.value = normalized.adventure || '';
        if (chapterInput) chapterInput.value = normalized.chapter || '';
    }

    function loadKeeperScope() {
        try {
            const raw = appStorage.getItem(KEEPER_HANDOUT_SCOPE_KEY);
            if (!raw) return { campaign: '', adventure: '', chapter: '' };
            const parsed = JSON.parse(raw);
            return {
                campaign: sanitizeDisplayScope(parsed && parsed.campaign, ''),
                adventure: sanitizeDisplayScope(parsed && parsed.adventure, ''),
                chapter: sanitizeDisplayScope(parsed && parsed.chapter, '')
            };
        } catch (e) {
            return { campaign: '', adventure: '', chapter: '' };
        }
    }

    function saveKeeperScope(scope) {
        try {
            appStorage.setItem(KEEPER_HANDOUT_SCOPE_KEY, JSON.stringify(scope || { campaign: '', adventure: '', chapter: '' }));
        } catch (e) {
            // Best effort.
        }
    }

    function getPlayerFilterFromInputs() {
        const campaignInput = document.getElementById('playerHandoutCampaignFilter');
        const adventureInput = document.getElementById('playerHandoutAdventureFilter');
        const chapterInput = document.getElementById('playerHandoutChapterFilter');
        return {
            campaign: sanitizeDisplayScope(campaignInput && campaignInput.value, ''),
            adventure: sanitizeDisplayScope(adventureInput && adventureInput.value, ''),
            chapter: sanitizeDisplayScope(chapterInput && chapterInput.value, '')
        };
    }

    function setPlayerFilterInputs(filter) {
        const normalized = filter || {};
        const campaignInput = document.getElementById('playerHandoutCampaignFilter');
        const adventureInput = document.getElementById('playerHandoutAdventureFilter');
        const chapterInput = document.getElementById('playerHandoutChapterFilter');
        if (campaignInput) campaignInput.value = normalized.campaign || '';
        if (adventureInput) adventureInput.value = normalized.adventure || '';
        if (chapterInput) chapterInput.value = normalized.chapter || '';
    }

    function loadPlayerFilter() {
        try {
            const raw = appStorage.getItem(PLAYER_HANDOUT_FILTER_KEY);
            if (!raw) return { campaign: '', adventure: '', chapter: '' };
            const parsed = JSON.parse(raw);
            return {
                campaign: sanitizeDisplayScope(parsed && parsed.campaign, ''),
                adventure: sanitizeDisplayScope(parsed && parsed.adventure, ''),
                chapter: sanitizeDisplayScope(parsed && parsed.chapter, '')
            };
        } catch (e) {
            return { campaign: '', adventure: '', chapter: '' };
        }
    }

    function savePlayerFilter(filter) {
        try {
            appStorage.setItem(PLAYER_HANDOUT_FILTER_KEY, JSON.stringify(filter || { campaign: '', adventure: '', chapter: '' }));
        } catch (e) {
            // Best effort.
        }
    }

    function matchesScope(handout, scope) {
        const active = scope || {};
        const campaign = (active.campaign || '').toString().trim().toLowerCase();
        const adventure = (active.adventure || '').toString().trim().toLowerCase();
        const chapter = (active.chapter || '').toString().trim().toLowerCase();
        if (campaign && (handout.campaign || '').toString().trim().toLowerCase() !== campaign) return false;
        if (adventure && (handout.adventure || '').toString().trim().toLowerCase() !== adventure) return false;
        if (chapter && (handout.chapter || '').toString().trim().toLowerCase() !== chapter) return false;
        return true;
    }

    function fillDatalistOptions(listId, values) {
        const datalist = document.getElementById(listId);
        if (!datalist) return;
        const unique = Array.from(new Set((values || []).map(v => (v || '').toString().trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));
        datalist.innerHTML = unique.map(v => `<option value="${v.replace(/"/g, '&quot;')}"></option>`).join('');
    }

    function refreshScopeOptionLists() {
        const keeperHandouts = loadHandouts(KEEPER_HANDOUTS_KEY, 'keeper');
        const playerHandouts = loadHandouts(PLAYER_HANDOUTS_KEY, 'player');
        const all = keeperHandouts.concat(playerHandouts);
        fillDatalistOptions('keeperHandoutCampaignOptions', all.map(h => h.campaign));
        fillDatalistOptions('keeperHandoutAdventureOptions', all.map(h => h.adventure));
        fillDatalistOptions('keeperHandoutChapterOptions', all.map(h => h.chapter));
        fillDatalistOptions('playerHandoutCampaignOptions', all.map(h => h.campaign));
        fillDatalistOptions('playerHandoutAdventureOptions', all.map(h => h.adventure));
        fillDatalistOptions('playerHandoutChapterOptions', all.map(h => h.chapter));
    }

    function summarizeScope(scope) {
        const values = [
            sanitizeDisplayScope(scope && scope.campaign, ''),
            sanitizeDisplayScope(scope && scope.adventure, ''),
            sanitizeDisplayScope(scope && scope.chapter, '')
        ].map(v => (v || '').toString().trim()).filter(Boolean);
        return values.length ? values.join(' / ') : 'All';
    }

    function isScopeActive(scope) {
        const normalized = scope || {};
        return !!(
            (normalized.campaign || '').toString().trim() ||
            (normalized.adventure || '').toString().trim() ||
            (normalized.chapter || '').toString().trim()
        );
    }

    function setHeaderScopeBadge(elementId, prefix, scope) {
        const badge = document.getElementById(elementId);
        if (!badge) return;
        const active = isScopeActive(scope);
        const text = `${prefix}: ${summarizeScope(scope)}`;
        badge.textContent = text;
        badge.title = text;
        badge.style.borderColor = active ? 'rgba(165, 214, 167, 0.95)' : 'rgba(255,255,255,0.35)';
        badge.style.background = active ? 'rgba(76, 175, 80, 0.45)' : 'rgba(255,255,255,0.18)';
        badge.style.color = active ? '#f7fff8' : '';
        badge.style.boxShadow = active ? '0 0 0 1px rgba(76, 175, 80, 0.22) inset' : 'none';
    }

    function refreshHandoutHeaderBadges() {
        setHeaderScopeBadge('keeperHandoutScopeBadge', 'Scope', getKeeperScopeFromInputs());
        setHeaderScopeBadge('playerHandoutFilterBadge', 'Filter', getPlayerFilterFromInputs());
    }

    function getHandoutScopeForUpload() {
        const raw = getKeeperScopeFromInputs();
        return {
            campaign: sanitizeDisplayScope(raw.campaign, 'Unsorted'),
            adventure: sanitizeDisplayScope(raw.adventure, 'General'),
            chapter: sanitizeDisplayScope(raw.chapter, 'Main')
        };
    }

    function applyKeeperScopeFromInputs() {
        const scope = getKeeperScopeFromInputs();
        saveKeeperScope(scope);
        refreshHandoutHeaderBadges();
        refreshKeeperHandoutsList();
    }

    function clearKeeperScopeSelection() {
        const emptyScope = { campaign: '', adventure: '', chapter: '' };
        setKeeperScopeInputs(emptyScope);
        saveKeeperScope(emptyScope);
        refreshHandoutHeaderBadges();
        refreshKeeperHandoutsList();
    }

    function applyPlayerFilterFromInputs() {
        const filter = getPlayerFilterFromInputs();
        savePlayerFilter(filter);
        refreshHandoutHeaderBadges();
        refreshPlayerHandoutsList();
    }

    function clearPlayerFilterSelection() {
        const emptyFilter = { campaign: '', adventure: '', chapter: '' };
        setPlayerFilterInputs(emptyFilter);
        savePlayerFilter(emptyFilter);
        refreshHandoutHeaderBadges();
        refreshPlayerHandoutsList();
    }

    function handoutMediaKind(handout) {
        const mime = (handout && handout.mimeType) || '';
        if (isImageMime(mime, handout)) return 'image';
        if (isAudioMime(mime)) return 'audio';
        if (isVideoMime(mime)) return 'video';
        if (isTextLikeMime(mime)) return 'text';
        return 'file';
    }

    function buildKeeperHandoutStoragePaths(scope, handoutId, filename) {
        const campaignPart = sanitizePathSegment(scope && scope.campaign, 48);
        const adventurePart = sanitizePathSegment(scope && scope.adventure, 48);
        const chapterPart = sanitizePathSegment(scope && scope.chapter, 48);
        const handoutPart = sanitizePathSegment(handoutId, 80);
        const safeFilename = sanitizePathSegment(filename, 120);
        const dir = `${HANDOUTS_LIBRARY_ROOT_DIR}/${campaignPart}/${adventurePart}/${chapterPart}/${handoutPart}`;
        const filePath = `${dir}/${safeFilename}`;
        return {
            dir,
            filePath
        };
    }

    // Helper: ask destination (server, vfs, or file)
    function askDest() {
        if (typeof window.showSaveDestinationDialog !== 'function') return Promise.resolve('file');
        return window.showSaveDestinationDialog('').then(function(r) { return r.destination || null; });
    }

    // Helper: ask source (server, vfs, or file)
    function askSrc() {
        if (typeof window.showLoadSourceDialog !== 'function') return Promise.resolve('file');
        return window.showLoadSourceDialog().then(function(r) { return r.source || null; });
    }

    // Upload handout media (keeper) - asks source
    async function uploadHandouts() {
        const source = await askSrc();
        if (!source) return;

        if (source === 'server' && typeof window.showServerOpenDialog === 'function') {
            const result = await window.showServerOpenDialog({ binary: true, recentApp: 'handouts' });
            if (result.loaded && result.content) {
                try {
                    const filename = (result.filename || 'server-media').toString();
                    const mimeType = guessMimeFromFilename(filename);
                    const preview = isImageMime(mimeType, { filename: filename })
                        ? ('data:' + mimeType + ';base64,' + result.content)
                        : '';
                    await uploadKeeperHandoutFromBase64(filename, mimeType, result.content, preview);
                    if (window.showExperienceNotification) {
                        window.showExperienceNotification('Handout uploaded to keeper archive', '#4CAF50', 'white', 3000);
                    }
                } catch (error) {
                    if (window.showExperienceNotification) {
                        const filename = (result.filename || 'server-media').toString();
                        const reason = formatHandoutUploadErrorMessage(error);
                        window.showExperienceNotification(`Failed to upload "${filename}": ${reason}`, '#f44336', 'white', 5200);
                    }
                }
            }
        } else if (source === 'vfs' && typeof window.showVfsOpenDialog === 'function') {
            const vfsResult = await window.showVfsOpenDialog({ recentApp: 'handouts' });
            if (vfsResult.loaded && vfsResult.content) {
                try {
                    const filename = (vfsResult.filename || 'local-media').toString();
                    const mimeType = guessMimeFromFilename(filename);
                    // VFS data may be string or ArrayBuffer — convert to base64
                    let base64Content;
                    if (typeof vfsResult.content === 'string') {
                        base64Content = btoa(unescape(encodeURIComponent(vfsResult.content)));
                    } else if (vfsResult.content instanceof ArrayBuffer) {
                        const bytes = new Uint8Array(vfsResult.content);
                        let binary = '';
                        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
                        base64Content = btoa(binary);
                    } else {
                        base64Content = btoa(String(vfsResult.content));
                    }
                    const preview = isImageMime(mimeType, { filename: filename })
                        ? ('data:' + mimeType + ';base64,' + base64Content)
                        : '';
                    await uploadKeeperHandoutFromBase64(filename, mimeType, base64Content, preview);
                    if (window.showExperienceNotification) {
                        window.showExperienceNotification('Handout uploaded to keeper archive', '#4CAF50', 'white', 3000);
                    }
                } catch (error) {
                    if (window.showExperienceNotification) {
                        const filename = (vfsResult.filename || 'local-media').toString();
                        const reason = formatHandoutUploadErrorMessage(error);
                        window.showExperienceNotification(`Failed to upload "${filename}": ${reason}`, '#f44336', 'white', 5200);
                    }
                }
            }
        } else {
            const fileInput = document.getElementById('handoutFileInput');
            if (!fileInput) return;
            fileInput.click();
        }
    }

    function fileToDataUrl(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve((reader.result || '').toString());
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    }

    function pickPreviewDataUrlForRecord(record, preferredDataUrl) {
        if (preferredDataUrl && isImageMime(record && record.mimeType, record)) {
            return preferredDataUrl;
        }
        if (record && record.imageData) {
            return record.imageData;
        }
        return buildMediaPlaceholderDataUrl(record && record.mimeType);
    }

    async function downscalePreviewImageDataUrl(dataUrl, mimeType, maxWidth = 640, maxHeight = 640, quality = 0.72) {
        const sourceData = (dataUrl || '').toString();
        if (!sourceData.startsWith('data:image/')) return sourceData;

        const effectiveMime = normalizeMimeType(mimeType) || mimeFromDataUrl(sourceData);
        if (isSvgMime(effectiveMime)) {
            return sourceData;
        }

        return new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                let width = img.width || 0;
                let height = img.height || 0;
                if (!width || !height) {
                    resolve(sourceData);
                    return;
                }

                if (width > maxWidth || height > maxHeight) {
                    const ratio = Math.min(maxWidth / width, maxHeight / height);
                    width = Math.max(1, Math.floor(width * ratio));
                    height = Math.max(1, Math.floor(height * ratio));
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve(sourceData);
                    return;
                }
                ctx.drawImage(img, 0, 0, width, height);

                try {
                    const out = canvas.toDataURL('image/webp', quality);
                    resolve(out || sourceData);
                } catch (e) {
                    resolve(sourceData);
                }
            };
            img.onerror = () => resolve(sourceData);
            img.src = sourceData;
        });
    }

    async function buildKeeperPreviewDataUrl(preferredDataUrl, mimeType, filename) {
        const fileHint = { filename: filename || '' };
        const effectiveMime = normalizeMimeType(mimeType) || mimeFromDataUrl(preferredDataUrl) || guessMimeFromFilename(filename || '');
        if (!isImageMime(effectiveMime, fileHint)) {
            return '';
        }

        const input = (preferredDataUrl || '').toString();
        if (!input.startsWith('data:image/')) {
            return '';
        }
        return downscalePreviewImageDataUrl(input, effectiveMime);
    }

    function dataUrlToBase64(dataUrl) {
        const value = (dataUrl || '').toString();
        const commaIndex = value.indexOf(',');
        if (commaIndex < 0) return '';
        return value.substring(commaIndex + 1).trim();
    }

    function splitBase64IntoParts(base64Content, partLen = HANDOUT_CHUNK_PART_BASE64_LEN) {
        const source = (base64Content || '').toString();
        if (!source) return [];
        const size = Math.max(10000, parseInt(partLen, 10) || HANDOUT_CHUNK_PART_BASE64_LEN);
        const parts = [];
        for (let i = 0; i < source.length; i += size) {
            parts.push(source.substring(i, i + size));
        }
        return parts;
    }

    async function uploadChunkedHandoutPayload(paths, safeBase, originalFilename, mimeType, base64Content) {
        const chunks = splitBase64IntoParts(base64Content, HANDOUT_CHUNK_PART_BASE64_LEN);
        if (!chunks.length) {
            throw new Error('Chunked handout upload has no data.');
        }

        const partFiles = [];
        for (let i = 0; i < chunks.length; i++) {
            const partName = `${safeBase}.part${String(i).padStart(5, '0')}.b64`;
            const encodedChunk = utf8ToBase64(chunks[i]);
            if (!encodedChunk) {
                throw new Error('Failed to encode handout chunk for upload.');
            }
            await window.serverFiles.uploadFile(partName, encodedChunk, paths.dir);
            partFiles.push(partName);
        }

        const manifestName = `${safeBase}.manifest.json`;
        const manifestPath = `${paths.dir}/${manifestName}`;
        const manifestData = {
            version: 1,
            format: 'base64-chunks-v1',
            filename: originalFilename || `${safeBase}.${extensionFromMimeOrFilename(mimeType, originalFilename || safeBase)}`,
            mimeType: normalizeMimeType(mimeType) || guessMimeFromFilename(originalFilename || ''),
            baseDir: paths.dir,
            partSize: HANDOUT_CHUNK_PART_BASE64_LEN,
            totalBase64Length: base64Content.length,
            totalChunks: partFiles.length,
            parts: partFiles,
            uploadedAt: Date.now()
        };
        const manifestBase64 = utf8ToBase64(JSON.stringify(manifestData));
        if (!manifestBase64) {
            throw new Error('Failed to encode handout manifest for upload.');
        }
        await window.serverFiles.uploadFile(manifestName, manifestBase64, paths.dir);

        return {
            manifestPath: normalizeRelativePath(manifestPath),
            totalChunks: partFiles.length
        };
    }

    function pushKeeperHandoutRecord(record) {
        const game = nameContext();
        if (game && game.keeper) {
            record.nameGame = game.game;
            record.nameOwner = game.gm;
        }
        const handouts = loadHandouts(KEEPER_HANDOUTS_KEY, 'keeper');
        handouts.push(normalizeHandoutRecord(record, 'keeper'));
        saveHandouts(KEEPER_HANDOUTS_KEY, handouts);
        broadcastKeeperHandoutsChannel();
        refreshScopeOptionLists();
        refreshKeeperHandoutsList();
    }

    function pushPlayerHandoutRecord(record) {
        const handouts = loadHandouts(PLAYER_HANDOUTS_KEY, 'player');
        if (handouts.some(h => h.id === record.id)) {
            return;
        }
        handouts.push(normalizeHandoutRecord(record, 'player'));
        saveHandouts(PLAYER_HANDOUTS_KEY, handouts);
        refreshScopeOptionLists();
        refreshPlayerHandoutsList();
    }

    async function uploadKeeperHandoutToServer(filename, mimeType, previewDataUrl, uploadFn, fileOptionsInput, confirmedDirectories) {
        const keeperLogin = getLoginUsername();
        if (!keeperLogin) {
            throw new Error('Keeper login required for server handout storage.');
        }
        if (!window.serverFiles || typeof window.serverFiles.uploadFile !== 'function') {
            throw new Error('Server file API unavailable.');
        }
        if (typeof uploadFn !== 'function') {
            throw new Error('Upload handler is missing.');
        }

        const fileOptions = Object.assign({
            forceHttp: true,
            foreground: true,
            filePriority: 'normal',
            fileOrigin: 'keeper-handouts:upload',
            fileDeadlineMs: 60000,
            httpTimeoutMs: 45000,
            maxRetries: 1
        }, fileOptionsInput || {});
        const scope = getHandoutScopeForUpload();
        saveKeeperScope(getKeeperScopeFromInputs());

        const effectiveMime = normalizeMimeType(mimeType) || guessMimeFromFilename(filename || 'handout');
        const effectivePreviewDataUrl = (previewDataUrl || '').toString();

        const handoutId = Date.now() + '_' + Math.random().toString(36).substr(2, 9);
        const safeBase = sanitizePathSegment((filename || 'handout').replace(/\.[^/.]+$/g, ''), 80);
        const ext = extensionFromMimeOrFilename(effectiveMime, filename);
        const finalFilename = `${safeBase}.${ext}`;
        const paths = buildKeeperHandoutStoragePaths(scope, handoutId, finalFilename);

        await ensureDirectoryRecursive(paths.dir, fileOptions, confirmedDirectories);
        await uploadFn(finalFilename, paths.dir, fileOptions);
        const storedPath = normalizeRelativePath(paths.filePath);

        await writeAccessFile(paths.dir, [keeperLogin], fileOptions);

        const handoutRecord = {
            id: handoutId,
            name: filename || finalFilename,
            filename: finalFilename,
            mimeType: effectiveMime || guessMimeFromFilename(finalFilename),
            uploadedAt: Date.now(),
            timestamp: Date.now(),
            campaign: scope.campaign,
            adventure: scope.adventure,
            chapter: scope.chapter,
            loginUsername: keeperLogin,
            serverDir: paths.dir,
            serverPath: storedPath,
            serverOrigin: getServerOrigin(),
            fileUrl: buildPublicHandoutUrl(keeperLogin, storedPath, Date.now(), getServerOrigin()),
            storageMode: 'server-link',
            distributedTo: [],
            distributedLogins: [],
            imageData: ''
        };
        pushKeeperHandoutRecord(handoutRecord);
        return handoutRecord;
    }

    async function uploadKeeperHandoutFromBase64(filename, mimeType, base64Content, previewDataUrl) {
        const effectiveBase64 = (base64Content || '').toString().trim();
        if (!effectiveBase64) {
            throw new Error('Handout upload payload is empty.');
        }
        return uploadKeeperHandoutToServer(filename, mimeType, previewDataUrl, async (finalFilename, dirPath, options) => {
            await window.serverFiles.uploadFile(finalFilename, effectiveBase64, dirPath, options);
        });
    }

    async function uploadKeeperHandoutFromFile(file, fileOptions, confirmedDirectories) {
        const fileName = (file && file.name) ? file.name : 'handout';
        const fileMime = normalizeMimeType(file && file.type) || guessMimeFromFilename(fileName);
        if (!file) {
            throw new Error('No file selected.');
        }

        return uploadKeeperHandoutToServer(fileName, fileMime, '', async (finalFilename, dirPath, options) => {
            await window.serverFiles.uploadFile(finalFilename, file, dirPath, options);
        }, fileOptions, confirmedDirectories);
    }

    async function saveLegacyKeeperImageFallback(name, dataUrl, mimeTypeOverride) {
        const mimeType = normalizeMimeType(mimeTypeOverride) || guessMimeFromFilename(name || '');
        const preview = await buildKeeperPreviewDataUrl(dataUrl, mimeType, name || '');
        const scope = getHandoutScopeForUpload();
        saveKeeperScope(getKeeperScopeFromInputs());
        const handout = {
            id: Date.now() + '_' + Math.random().toString(36).substr(2, 9),
            name: name || 'handout-image',
            imageData: preview || dataUrl,
            uploadedAt: Date.now(),
            timestamp: Date.now(),
            campaign: scope.campaign,
            adventure: scope.adventure,
            chapter: scope.chapter,
            distributedTo: [],
            distributedLogins: [],
            storageMode: 'legacy-inline',
            mimeType: mimeType
        };
        pushKeeperHandoutRecord(handout);
    }

    function saveLocalPlayerMedia(name, dataUrl, mimeType) {
        const filter = getPlayerFilterFromInputs();
        const handout = {
            id: Date.now() + '_' + Math.random().toString(36).substr(2, 9),
            name: name || 'local-media',
            filename: name || 'local-media',
            imageData: isImageMime(mimeType, { filename: name }) ? dataUrl : buildMediaPlaceholderDataUrl(mimeType),
            inlineData: dataUrl || '',
            mimeType: mimeType || guessMimeFromFilename(name || ''),
            timestamp: Date.now(),
            uploadedAt: Date.now(),
            fromKeeper: false,
            campaign: sanitizeDisplayScope(filter.campaign, 'Local'),
            adventure: sanitizeDisplayScope(filter.adventure, 'Personal'),
            chapter: sanitizeDisplayScope(filter.chapter, 'Imported'),
            storageMode: 'local-inline'
        };
        pushPlayerHandoutRecord(handout);
    }

    // Compress image for legacy inline fallback transmission
    function compressImage(imageData, maxWidth = 320, maxHeight = 480, quality = 0.25) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
                let width = img.width;
                let height = img.height;

                if (width > maxWidth || height > maxHeight) {
                    const ratio = Math.min(maxWidth / width, maxHeight / height);
                    width = Math.floor(width * ratio);
                    height = Math.floor(height * ratio);
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;

                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);

                const compressedData = canvas.toDataURL('image/jpeg', quality);
                resolve(compressedData);
            };
            img.onerror = reject;
            img.src = imageData;
        });
    }

    async function uploadKeeperHandoutFiles(filesInput, optionsInput) {
        const files = Array.from(filesInput || []);
        if (files.length === 0) return { uploadedCount: 0, failedCount: 0, failedFiles: [] };
        const baseOperationId = String(optionsInput && optionsInput.operationId || ('keeper-upload-' + Date.now()))
            .replace(/[^a-zA-Z0-9_-]/g, '')
            .slice(0, 100);

        let uploadedCount = 0;
        let failedCount = 0;
        const failedFiles = [];
        const confirmedDirectories = new Set();

        for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
            const file = files[fileIndex];
            try {
                await uploadKeeperHandoutFromFile(file, {
                    operationId: `${baseOperationId}-${fileIndex + 1}`
                }, confirmedDirectories);
                uploadedCount++;
            } catch (error) {
                failedCount++;
                const reason = formatHandoutUploadErrorMessage(error);
                failedFiles.push(`${file.name}: ${reason}`);
            }
        }

        if (window.showExperienceNotification) {
            if (uploadedCount > 0 && failedCount === 0) {
                window.showExperienceNotification(`Uploaded ${uploadedCount} handout file(s) to keeper archive`, '#4CAF50', 'white', 3200);
            } else if (uploadedCount > 0 && failedCount > 0) {
                window.showExperienceNotification(`Uploaded ${uploadedCount}, failed ${failedCount}`, '#FF9800', 'white', 4300);
            } else {
                window.showExperienceNotification('No handouts uploaded to server', '#f44336', 'white', 3000);
            }
            if (failedFiles.length > 0) {
                const detail = failedFiles.slice(0, 2).join(' | ');
                window.showExperienceNotification(`Upload errors: ${detail}`, '#f44336', 'white', 6000);
            }
        }
        return { uploadedCount, failedCount, failedFiles };
    }

    // Handle keeper file selection
    async function handleHandoutFileSelection(event) {
        const target = event && event.target;
        try {
            return await uploadKeeperHandoutFiles(target && target.files);
        } finally {
            if (target) target.value = '';
        }
    }

    // Handle player local media selection
    async function handlePlayerHandoutFileSelection(event) {
        const files = event.target.files;
        if (!files || files.length === 0) return;

        for (const file of Array.from(files)) {
            try {
                const dataUrl = await fileToDataUrl(file);
                saveLocalPlayerMedia(file.name, dataUrl, file.type || guessMimeFromFilename(file.name));
            } catch (error) {
                // Skip unreadable files.
            }
        }

        event.target.value = '';
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Local media added to received handouts', '#4CAF50', 'white', 2800);
        }
    }

    // Upload handout media (player local import)
    async function uploadPlayerHandouts() {
        const source = await askSrc();
        if (!source) return;

        if (source === 'server' && typeof window.showServerOpenDialog === 'function') {
            const result = await window.showServerOpenDialog({ binary: true, recentApp: 'handouts' });
            if (result.loaded && result.content) {
                const filename = (result.filename || 'server-media').toString();
                const mime = guessMimeFromFilename(filename);
                const dataUrl = 'data:' + mime + ';base64,' + result.content;
                saveLocalPlayerMedia(filename, dataUrl, mime);
                if (window.showExperienceNotification) {
                    window.showExperienceNotification('Server media loaded to local handouts', '#4CAF50', 'white', 3000);
                }
            }
        } else {
            const fileInput = document.getElementById('playerHandoutFileInput');
            if (fileInput) fileInput.click();
        }
    }

    // Refresh keeper's handouts list
    function refreshKeeperHandoutsList() {
        const listContainer = document.getElementById('handoutsList');
        if (!listContainer) return;

        const handouts = loadHandouts(KEEPER_HANDOUTS_KEY, 'keeper');
        const scope = getKeeperScopeFromInputs();
        const visible = handouts.filter(h => matchesScope(h, scope));
        refreshHandoutHeaderBadges();
        refreshScopeOptionLists();

        if (handouts.length === 0) {
            listContainer.innerHTML = '<div style="padding: 10px; color: #888; font-style: italic;">No handouts uploaded yet. Click "Upload Handout Media" to add.</div>';
            return;
        }

        if (visible.length === 0) {
            listContainer.innerHTML = '<div style="padding: 10px; color: #888; font-style: italic;">No handouts match the selected campaign scope.</div>';
            return;
        }

        listContainer.innerHTML = '';
        visible.sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0));

        visible.forEach(handout => {
            const item = document.createElement('div');
            item.className = 'handout-item';

            const previewElement = buildMediaPreviewElement(handout, { openOnClick: false });

            const name = document.createElement('div');
            name.className = 'handout-item-name';
            name.textContent = handout.name;

            const scopeInfo = document.createElement('div');
            scopeInfo.style.cssText = 'font-size: 11px; color: #666; margin-bottom: 4px;';
            scopeInfo.textContent = getHandoutScopeLabel(handout);

            const distributedInfo = document.createElement('div');
            distributedInfo.style.cssText = 'font-size: 11px; color: #666; margin-bottom: 5px;';
            distributedInfo.textContent = handout.distributedTo.length > 0
                ? `Sent to ${handout.distributedTo.length} player(s)`
                : 'Not yet distributed';

            const transportInfo = document.createElement('div');
            transportInfo.style.cssText = 'font-size: 10px; color: #777; margin-bottom: 6px;';
            const storageMode = normalizeHandoutStorageMode(handout.storageMode, handout.serverPath ? 'server-link' : 'legacy-inline');
            if (storageMode === 'server-link') {
                transportInfo.textContent = 'Transport: server link + .access';
            } else if (storageMode === 'server-chunked-link') {
                transportInfo.textContent = 'Transport: server chunked link + .access';
            } else {
                transportInfo.textContent = 'Transport: legacy inline';
            }

            const actions = document.createElement('div');
            actions.className = 'handout-item-actions';

            const distributeBtn = document.createElement('button');
            distributeBtn.className = 'handout-distribute-btn';
            distributeBtn.textContent = '📤 Distribute';
            distributeBtn.onclick = () => showHandoutDistributionModal(handout);

            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'handout-delete-btn';
            deleteBtn.textContent = '🗑️ Delete';
            deleteBtn.onclick = () => deleteHandout(handout.id);

            actions.appendChild(distributeBtn);
            actions.appendChild(deleteBtn);

            item.appendChild(previewElement);
            item.appendChild(name);
            item.appendChild(scopeInfo);
            item.appendChild(distributedInfo);
            item.appendChild(transportInfo);
            item.appendChild(actions);
            listContainer.appendChild(item);
        });
    }

    // Show distribution modal
    let batch = null;
    window.showHandoutBatch = async function (ids, completed) {
        const ctx = nameContext();
        if (!ctx?.keeper || !Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === 'string' && id)) {
            throw new Error('Select handouts as the active game GM.');
        }
        const archive = new Map(loadHandouts(KEEPER_HANDOUTS_KEY, 'keeper').map(h => [h.id, h]));
        const files = [...new Set(ids)].map(id => archive.get(id));
        if (files.some(h => !h || !matchesOwner(h, ctx, true))) throw new Error('Selection unavailable in this game.');
        await showHandoutDistributionModal(files[0], { files, completed, jobs: null });
    };

    function renderBatchFiles() {
        const list = byId('handoutBatchFiles');
        list.replaceChildren();
        for (const file of batch.files) {
            const label = document.createElement('label');
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = true;
            box.onchange = () => {
                if (box.checked) batch.files.push(file);
                else batch.files = batch.files.filter(h => h.id !== file.id);
                label.style.opacity = box.checked ? '1' : '0.6';
                updateSendButton();
            };
            const img = document.createElement('img');
            img.loading = 'lazy';
            img.alt = '';
            img.src = previewSource(file);
            const info = document.createElement('span');
            info.textContent = file.name;
            const scope = document.createElement('small');
            scope.textContent = getHandoutScopeLabel(file);
            info.append(scope);
            label.append(box, img, info);
            list.append(label);
        }
    }

    function previewSource(handout) {
        const inline = handout.imageData && !isGeneratedPlaceholderDataUrl(handout.imageData) ? handout.imageData : '';
        return inline || (isImageMime(handout.mimeType, handout) ? resolveHandoutAssetUrl(handout, handout.timestamp) : '')
            || buildMediaPlaceholderDataUrl(handout.mimeType);
    }

    async function showHandoutDistributionModal(handout, selection = null) {
        if (sending) return;
        if (typeof handout === 'string') {
            handout = loadHandouts(KEEPER_HANDOUTS_KEY, 'keeper').find(entry => entry.id === handout);
        }
        if (!handout || typeof handout !== 'object' || !handout.id) throw new Error('HANDOUT_NOT_FOUND');
        const context = nameContext();
        if (!context && window.loginManager?.getActiveGameState?.()?.gameName) {
            alert('Wait for the game connection to be verified, then try again.');
            return;
        }
        batch = selection;
        currentHandoutForDistribution = handout;
        byId('handoutResend').checked = false;
        byId('handoutResend').onchange = updateSendButton;
        resetRoster(context);

        // Clear manual recipients when opening new modal
        manualRecipients = [];

        const modal = document.getElementById('handoutDistributionModal');
        const previewImg = document.getElementById('handoutPreviewImg');
        const nameInput = document.getElementById('handoutNameInput');
        const manualInput = document.getElementById('handoutManualRecipient');

        if (!modal || !previewImg || !nameInput) return;

        modal.classList.toggle('batch', !!batch);
        modal.querySelector('h3').lastChild.textContent = batch ? ' Distribute Handouts' : ' Distribute Handout';
        byId('handoutBatch').hidden = !batch;
        byId('cancelHandoutDistribution').textContent = 'Cancel';
        if (batch) {
            byId('handoutBatchFiles').inert = false;
            byId('handoutBatchStatus').textContent = '';
            byId('handoutBatchProgress').hidden = true;
            byId('handoutResend').disabled = false;
            renderBatchFiles();
        } else previewImg.src = previewSource(handout);
        nameInput.value = handout.name;
        if (manualInput) manualInput.value = '';

        const scopeLabel = document.getElementById('handoutScopeLabel');
        if (scopeLabel) {
            scopeLabel.textContent = `Scope: ${getHandoutScopeLabel(handout)}`;
        }

        const distributeToAll = document.getElementById('distributeToAll');
        if (distributeToAll) distributeToAll.checked = false;

        modal.style.display = 'flex';
        await refreshHandoutPlayerList();
    }

    let rosterContext = null, rosterTimer, rosterVersion = 0, rosterRows = [], sending = false;
    const chosen = new Map();
    const changed = new Set();
    const byId = id => document.getElementById(id);
    const identity = row => JSON.stringify([row.login, row.online]);

    function batchJobs(logins) {
        const resend = byId('handoutResend').checked;
        return batch.files.flatMap(file => logins.map(login => ({
            file, login, status: !resend && file.distributedTo.includes(login) ? 'skipped' : 'failed'
        })));
    }

    function updateSendButton() {
        const button = byId('confirmHandoutDistribution');
        button.disabled = sending || (!!rosterContext && !chosen.size);
        button.textContent = rosterContext ? 'Send (' + chosen.size + ')' : 'Send Handout';
        if (batch) {
            const count = batch.files.length;
            byId('handoutBatchCount').textContent = 'Selected handouts (' + count + ')';
            button.disabled ||= !count;
            button.textContent = 'Send ' + count + (count === 1 ? ' handout' : ' handouts') +
                ' to ' + chosen.size + (chosen.size === 1 ? ' player' : ' players');
            if (!batch.jobs) {
                const jobs = batchJobs([...chosen.keys()]);
                const skipped = jobs.filter(j => j.status === 'skipped');
                const remaining = jobs.length - skipped.length;
                byId('handoutBatchStatus').textContent = skipped.length
                    ? 'Previously sent. Skipping:\n' + skipped.map(j => j.file.name + ' / ' + j.login).join('\n')
                    : '';
                if (skipped.length) button.textContent = 'Send ' + remaining + ' of ' + jobs.length + ' transfers';
                button.disabled ||= !remaining;
            } else {
                const remaining = batch.jobs.filter(job => job.status === 'failed' && chosen.has(job.login)).length;
                button.disabled ||= !remaining;
                button.hidden = !remaining;
                button.textContent = sending ? 'Sending...' : remaining ? 'Retry failed (' + remaining + ')' : '';
            }
        }
    }

    function resetRoster(context) {
        clearTimeout(rosterTimer);
        rosterVersion++;
        rosterContext = context;
        byId('confirmHandoutDistribution').hidden = false;
        rosterRows = [];
        chosen.clear();
        changed.clear();
        byId('handoutPlayerList').replaceChildren();
        byId('handoutSearch').value = '';
        byId('handoutRosterNotice').textContent = '';
        byId('handoutRosterTools').hidden = !context;
        byId('distributeToAll').parentElement.parentElement.hidden = !!context;
        byId('handoutManualEntry').hidden = !!context;
        updateSendButton();
    }

    function renderRoster() {
        const list = byId('handoutPlayerList');
        const scroll = list.scrollTop;
        const expanded = list.querySelector('details')?.open;
        const query = byId('handoutSearch').value.trim().toLowerCase();
        const offline = document.createElement('details');
        const summary = document.createElement('summary');
        offline.append(summary);
        const fragment = document.createDocumentFragment();
        let count = 0, selectedOffline = 0;
        for (const row of rosterRows) {
            if (!row.login.toLowerCase().includes(query)) continue;
            const label = document.createElement('label');
            label.style.cssText = 'display:flex;align-items:center;gap:10px;padding:7px;cursor:pointer;color:#202626;border-radius:4px;margin-bottom:3px';
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.className = 'handout-player-checkbox';
            box.value = row.login;
            box.style.cssText = 'transition:none!important;transform:none!important;animation:none!important;flex:none';
            box.checked = chosen.has(row.login);
            const paint = () => {
                label.style.background = changed.has(row.login) ? '#fff1ce' : box.checked ? '#c6ecdf' : '#f2f5f4';
            };
            paint();
            box.onchange = () => {
                if (box.checked) chosen.set(row.login, identity(row));
                else chosen.delete(row.login);
                changed.delete(row.login);
                status.textContent = row.online ? 'Online' : 'Offline';
                paint();
                updateSendButton();
                if (!changed.size) byId('handoutRosterNotice').textContent = '';
            };
            label.append(box);
            const icon = document.createElement('span');
            icon.style.cssText = 'flex:0 0 36px;height:36px;width:36px;object-fit:cover;border-radius:50%;background:#dae3e7;display:grid;place-items:center';
            icon.textContent = row.login.slice(0, 2).toUpperCase();
            const info = document.createElement('div');
            info.style.cssText = 'flex:1;min-width:0;overflow-wrap:anywhere';
            const title = document.createElement('strong');
            title.textContent = row.login;
            info.append(title);
            const status = document.createElement('small');
            status.textContent = changed.has(row.login) ? 'Reselect' : row.online ? 'Online' : 'Offline';
            status.style.color = row.online ? '#126447' : '#464e55';
            label.append(icon, info, status);
            if (row.online) fragment.append(label);
            else { offline.append(label); count++; if (box.checked) selectedOffline++; }
        }
        if (count) {
            summary.textContent = 'Offline (' + count + ')';
            offline.open = !!(expanded || query || selectedOffline);
            fragment.append(offline);
        }
        if (!fragment.childNodes.length) fragment.append('No matching players');
        list.replaceChildren(fragment);
        list.scrollTop = scroll;
        updateSendButton();
    }

    async function fetchRoster(ctx) {
        if (!ctx.keeper || !sameContext(ctx)) throw new Error('Game changed');
        const result = await window.TSimWebSocket.sheetRoster(ctx.game);
        if (result.game !== ctx.game || !Array.isArray(result.rows) || !sameContext(ctx)) throw new Error('Roster unavailable');
        return result.rows;
    }

    async function refreshRoster() {
        clearTimeout(rosterTimer);
        const version = ++rosterVersion;
        const ctx = rosterContext;
        try {
            const rows = await fetchRoster(ctx);
            if (version !== rosterVersion) return;
            for (const [login, key] of chosen) {
                const row = rows.find(r => r.login === login);
                if (!row || identity(row) !== key) {
                    chosen.delete(login);
                    changed.add(login);
                }
            }
            const sorted = rows.slice()
                .sort((a,b) => Number(b.online) - Number(a.online) || a.login.localeCompare(b.login));
            const needsRender = !rosterRows.length || JSON.stringify(rosterRows) !== JSON.stringify(sorted);
            rosterRows = sorted;
            if (needsRender) renderRoster();
            else updateSendButton();
            byId('handoutRosterNotice').textContent = changed.size ? 'Selection changed. Check: ' + [...changed].join(', ') : '';
        } catch (error) {
            if (version !== rosterVersion) return;
            byId('handoutRosterNotice').textContent = 'Could not verify players. Refresh to retry.';
            byId('confirmHandoutDistribution').disabled = true;
        } finally {
            if (version === rosterVersion && !sending) rosterTimer = setTimeout(refreshRoster, 4000);
        }
    }

    // Refresh player list for handout distribution
    async function refreshHandoutPlayerList() {
        if (rosterContext) return refreshRoster();
        const listContainer = document.getElementById('handoutPlayerList');
        if (!listContainer) return;

        const playerListKey = 'coc_keeper_player_list';
        let sessionNames = [];
        try {
            const stored = appStorage.getItem(playerListKey);
            sessionNames = stored ? JSON.parse(stored) : [];
            if (!Array.isArray(sessionNames)) sessionNames = [];
        } catch (e) {
            sessionNames = [];
        }

        const liveWhoRows = await fetchLiveHandoutWhoRows();
        let onlineSessions = liveWhoRows
            .filter(row => row && row.online)
            .map(row => normalizeHandoutSessionName(row.sessionName))
            .filter(Boolean);

        // Fallback to legacy online list helper when WHO parsing fails or is unavailable.
        if (onlineSessions.length === 0 && typeof window.getOnlineUsersList === 'function') {
            const onlineUsersRaw = await window.getOnlineUsersList();
            if (Array.isArray(onlineUsersRaw)) {
                onlineSessions = onlineUsersRaw.map(normalizeHandoutSessionName).filter(Boolean);
            }
        }

        // Additive-only merge: keep ALL stored entries, only ADD new online users
        const existingUpper = new Set(sessionNames.filter(Boolean).map(n => String(n).trim().toUpperCase()));
        const allOnline = liveWhoRows
            .map(row => normalizeHandoutSessionName(row && row.sessionName))
            .concat(onlineSessions)
            .filter(Boolean);
        let addedNew = false;
        allOnline.forEach(name => {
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
                // Best-effort persistence only.
            }
        }

        const onlineSessionSet = new Set(onlineSessions.map(v => v.toUpperCase()));
        const onlineTargetSet = new Set(
            onlineSessions
                .map(resolveHandoutRecipientTargetSession)
                .filter(Boolean)
                .map(v => v.toUpperCase())
        );

        // Build lookup map for WHO login usernames from live rows
        const whoLoginMap = new Map();
        liveWhoRows.forEach(row => {
            if (row && row.sessionName && row.loginUsername) {
                whoLoginMap.set(normalizeHandoutSessionName(row.sessionName).toUpperCase(), row.loginUsername);
            }
        });

        const ONE_HOUR = 60 * 60 * 1000;
        const now = Date.now();
        const selfTargets = buildHandoutSelfRecipientTargetSet();
        const recipientMapByTarget = new Map();

        const upsertRecipientCandidate = (sessionName, knownLoginUsername) => {
            const normalizedSession = normalizeHandoutSessionName(sessionName);
            if (!normalizedSession) return;
            if (shouldHideHandoutRecipient(normalizedSession)) return;

            const targetSession = resolveHandoutRecipientTargetSession(normalizedSession);
            const targetKey = (targetSession || '').toUpperCase();
            if (!targetKey) return;
            if (selfTargets.has(targetKey)) return;
            if (shouldHideHandoutRecipient(targetSession)) return;

            const activityKey = 'coc_player_activity_' + normalizedSession;
            const lastActivity = parseInt(appStorage.getItem(activityKey), 10) || 0;
            const idleTime = now - lastActivity;
            const isOnline = onlineTargetSet.has(targetKey) || onlineSessionSet.has(normalizedSession.toUpperCase());
            const isActive = isOnline && idleTime < ONE_HOUR;
            const displayName = targetKey === 'SL'
                ? 'Keeper'
                : (normalizedSession || '').replace(/_/g, ' ');

            const loginUsername = knownLoginUsername || (window.lookupWhoLoginUsername ? window.lookupWhoLoginUsername(normalizedSession) : '');

            const candidate = {
                sessionName: normalizedSession,
                targetSession: targetSession,
                targetKey: targetKey,
                displayName: displayName || normalizedSession,
                loginUsername: loginUsername,
                isOnline: isOnline,
                isActive: isActive,
                lastActivity: lastActivity
            };

            const existing = recipientMapByTarget.get(targetKey);
            if (!existing || shouldPreferHandoutRecipientEntry(candidate, existing)) {
                recipientMapByTarget.set(targetKey, candidate);
            } else if (candidate.loginUsername && !existing.loginUsername) {
                existing.loginUsername = candidate.loginUsername;
            }
        };

        // Inject WHO users from chat's parser FIRST — username already paired correctly
        if (window.lastWhoUsers) {
            window.lastWhoUsers.forEach(u => {
                if (u.name) upsertRecipientCandidate(u.name, u.username || '');
            });
        }

        sessionNames.forEach(n => upsertRecipientCandidate(n));
        onlineSessions.forEach(n => upsertRecipientCandidate(n));

        // Remove stale offline entries whose display name matches an online entry.
        // This prevents old keeper-list session names from appearing alongside
        // current WHO session names for the same player.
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
        allPlayersByTarget.forEach(candidate => {
            const displayKey = buildHandoutRecipientDisplayKey(candidate);
            if (!displayKey) return;
            const existing = recipientMapByDisplay.get(displayKey);
            if (!existing || shouldPreferHandoutRecipientEntry(candidate, existing)) {
                recipientMapByDisplay.set(displayKey, candidate);
            }
        });
        const allPlayers = Array.from(recipientMapByDisplay.values()).sort((a, b) => {
            if (a.isActive !== b.isActive) return b.isActive ? 1 : -1;
            if (a.isOnline !== b.isOnline) return b.isOnline ? 1 : -1;
            return (a.displayName || '').localeCompare(b.displayName || '');
        });
        const allPlayerDisplayKeys = new Set(allPlayers.map(buildHandoutRecipientDisplayKey).filter(Boolean));

        manualRecipients = Array.from(new Set(
            (manualRecipients || [])
                .map(resolveHandoutRecipientTargetSession)
                .filter(Boolean)
        ));

        listContainer.innerHTML = '';
        const shownManualDisplayKeys = new Set();

        manualRecipients.forEach(recipientTarget => {
            const targetKey = (recipientTarget || '').toUpperCase();
            if (!targetKey) return;
            if (selfTargets.has(targetKey)) return;
            if (shouldHideHandoutRecipient(recipientTarget)) return;
            if (recipientMapByTarget.has(targetKey)) return;
            const manualDisplayName = targetKey === 'SL'
                ? 'Keeper'
                : resolveHandoutParticipantDisplayName(recipientTarget);
            const manualDisplayKey = normalizeHandoutSessionName(manualDisplayName || recipientTarget).toLowerCase();
            if (manualDisplayKey && allPlayerDisplayKeys.has(manualDisplayKey)) return;
            if (manualDisplayKey && shownManualDisplayKeys.has(manualDisplayKey)) return;
            if (manualDisplayKey) shownManualDisplayKeys.add(manualDisplayKey);

            const label = document.createElement('label');
            label.style.cssText = 'display: flex; align-items: center; padding: 4px; cursor: pointer; background: #e8f5e9; border-radius: 3px; margin-bottom: 2px;';

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.value = recipientTarget;
            checkbox.className = 'handout-player-checkbox';
            checkbox.style.marginRight = '8px';
            checkbox.checked = true;

            const displayName = manualDisplayName;
            const span = document.createElement('span');
            span.innerHTML = `<strong>${displayName || recipientTarget}</strong> <span style="color: #666; font-size: 11px;">(manually added)</span>`;
            span.style.cssText = 'color: #000;';

            const removeBtn = document.createElement('button');
            removeBtn.textContent = 'x';
            removeBtn.style.cssText = 'margin-left: auto; padding: 2px 6px; font-size: 10px; cursor: pointer; background: #f44336; color: white; border: none; border-radius: 2px;';
            removeBtn.onclick = (e) => {
                e.preventDefault();
                const removeKey = targetKey;
                manualRecipients = manualRecipients.filter(r => (resolveHandoutRecipientTargetSession(r) || '').toUpperCase() !== removeKey);
                refreshHandoutPlayerList();
            };

            label.appendChild(checkbox);
            label.appendChild(span);
            label.appendChild(removeBtn);
            listContainer.appendChild(label);
        });

        if (allPlayers.length === 0 && manualRecipients.length === 0) {
            listContainer.innerHTML = '<div style="padding: 8px; color: #888; font-style: italic;">No players found. Use manual entry below.</div>';
            return;
        }

        let shownOfflineDivider = false;
        allPlayers.forEach(({ sessionName, targetSession, targetKey, displayName, loginUsername, isOnline, isActive }) => {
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
            checkbox.dataset.online = String(isOnline);
            checkbox.className = 'handout-player-checkbox';
            checkbox.style.marginRight = '4px';

            let avatar = null;
            if (targetKey === 'SL' && typeof window.createKeeperAvatarIcon === 'function') {
                avatar = window.createKeeperAvatarIcon(22);
            } else if (window.createPlayerAvatarIcon) {
                avatar = window.createPlayerAvatarIcon(sessionName, 22, loginUsername);
            }

            const parenText = loginUsername && targetKey !== 'SL'
                ? loginUsername
                : (isActive ? 'active' : (isOnline ? 'online' : 'offline'));

            const span = document.createElement('span');
            span.innerHTML = `<strong>${displayName || targetSession}</strong> <span style="color: #888; font-size: 11px;">(${parenText})</span>`;
            span.style.cssText = 'color: #000;';

            label.appendChild(checkbox);
            if (avatar) label.appendChild(avatar);
            label.appendChild(span);
            listContainer.appendChild(label);
        });
    }

    // Add manual recipient to the list
    function addManualRecipient() {
        const input = document.getElementById('handoutManualRecipient');
        if (!input) return;

        const rawRecipient = normalizeHandoutSessionName(input.value);
        if (!rawRecipient) {
            alert('Please enter a recipient name');
            return;
        }

        if (shouldHideHandoutRecipient(rawRecipient)) {
            alert('This recipient cannot receive handouts');
            return;
        }

        const recipientTarget = resolveHandoutRecipientTargetSession(rawRecipient);
        if (!recipientTarget) {
            alert('Please enter a valid recipient name');
            return;
        }

        const recipientKey = recipientTarget.toUpperCase();
        const selfTargets = buildHandoutSelfRecipientTargetSet();
        if (selfTargets.has(recipientKey)) {
            alert('You cannot send a handout to yourself');
            return;
        }

        const existingCheckbox = Array.from(document.querySelectorAll('.handout-player-checkbox'))
            .find(cb => (normalizeHandoutSessionName(cb.value) || '').toUpperCase() === recipientKey);
        if (existingCheckbox) {
            existingCheckbox.checked = true;
            input.value = '';
            if (window.showExperienceNotification) {
                const displayName = recipientKey === 'SL' ? 'Keeper' : resolveHandoutParticipantDisplayName(recipientTarget);
                window.showExperienceNotification(`Selected "${displayName || recipientTarget}"`, '#4CAF50', 'white', 2000);
            }
            return;
        }

        const alreadyAdded = manualRecipients.some(r => (resolveHandoutRecipientTargetSession(r) || '').toUpperCase() === recipientKey);
        if (alreadyAdded) {
            alert('This recipient is already in the list');
            return;
        }

        manualRecipients.push(recipientTarget);
        input.value = '';
        refreshHandoutPlayerList();

        if (window.showExperienceNotification) {
            const displayName = recipientKey === 'SL' ? 'Keeper' : resolveHandoutParticipantDisplayName(recipientTarget);
            window.showExperienceNotification(`Added "${displayName || recipientTarget}" to recipient list`, '#4CAF50', 'white', 2000);
        }
    }

    // Confirm handout distribution
    async function confirmHandoutDistribution() {
        if (sending || !currentHandoutForDistribution) return;
        const ctx = rosterContext;
        if (!ctx && window.loginManager?.getActiveGameState?.()?.gameName) return;
        sending = true;
        updateSendButton();
        try {
            if (ctx) {
                const before = new Map(chosen);
                const rows = await fetchRoster(ctx);
                if (rosterContext !== ctx || !sameContext(ctx)) return;
                if (before.size !== chosen.size || [...before].some(([login,key]) =>
                    chosen.get(login) !== key || !rows.some(row => row.login === login && identity(row) === key))) {
                    await refreshRoster();
                    return;
                }
            }
            if (batch) await sendBatch(ctx);
            else await sendSelectedHandouts();
        } catch (error) {
            alert('Handout distribution stopped: ' + error.message);
        } finally {
            sending = false;
            updateSendButton();
            if (rosterContext === ctx && ctx) refreshRoster();
        }
    }

    // Update only metadata: re-saving the entire library would rewrite inline media for every recipient.
    function recordBatchAccess(ctx, file, login, sent) {
        if (!sameContext(ctx)) throw new Error('Game changed');
        const list = JSON.parse(appStorage.getItem(KEEPER_HANDOUTS_KEY) || '[]');
        const record = list.find(h => h.id === file.id);
        if (!record || !matchesOwner(record, ctx, true)) throw new Error('Handout unavailable');
        record.distributedLogins = [...new Set([...(record.distributedLogins || []), ...file.distributedLogins])];
        if (sent) record.distributedTo = [...new Set([...(record.distributedTo || []), login])];
        appStorage.setItem(KEEPER_HANDOUTS_KEY, JSON.stringify(list));
    }

    async function sendBatch(ctx) {
        const { files, completed } = batch;
        const confirmed = new Map(chosen);
        const resend = byId('handoutResend');
        const progress = byId('handoutBatchProgress');
        const status = byId('handoutBatchStatus');
        const fallback = byId('handoutCompressionToggle').checked;
        if (!batch.jobs) {
            batch.jobs = batchJobs([...confirmed.keys()]);
        }
        const jobs = batch.jobs;
        const queue = jobs.filter(j => j.status === 'failed' && confirmed.has(j.login));
        updateSendButton();
        const body = byId('handoutDistributionModal').querySelector('.modal-body');
        body.inert = true;
        resend.disabled = true;
        byId('handoutBatchFiles').inert = true;
        progress.hidden = !queue.length;
        progress.max = queue.length || 1;
        progress.value = 0;
        clearTimeout(rosterTimer);
        rosterVersion++;
        let stopped = '';
        const notes = [];
        try {
            for (const file of files) {
                const targets = queue.filter(j => j.file === file);
                if (!targets.length) continue;
                const sent = [];
                for (const job of targets) {
                    const { login } = job;
                    status.textContent = 'Sending ' + (progress.value + 1) + ' of ' + queue.length + ': ' + file.name + ' / ' + login;
                    const rows = await fetchRoster(ctx);
                    const live = rows.find(row => row.login === login);
                    const valid = live && identity(live) === confirmed.get(login);
                    if (!valid || changed.has(login)) {
                        chosen.delete(login);
                        changed.add(login);
                        job.error = 'Reselect player';
                        progress.value++;
                        continue;
                    }
                    const current = JSON.parse(appStorage.getItem(KEEPER_HANDOUTS_KEY) || '[]').find(h => h.id === file.id);
                    if (!current || !matchesOwner(current, ctx, true) || current.name !== file.name || (current.serverPath || '') !== file.serverPath) {
                        job.error = 'Handout changed or removed';
                        progress.value++;
                        continue;
                    }
                    file.distributedLogins = [...new Set([...file.distributedLogins, ...(current.distributedLogins || [])])];
                    file.nameRevision = current.nameRevision || 0;
                    file.nameGame = ctx.game;
                    file.nameOwner = ctx.gm;
                    try {
                        await sendHandoutToPlayer(file, login, fallback, null, {
                            check: () => {
                                if (!sameContext(ctx)) throw new Error('Game changed');
                            },
                            granted: logins => {
                                file.distributedLogins = logins;
                                recordBatchAccess(ctx, file, login, false);
                            }
                        });
                        job.status = 'sent';
                        sent.push(login);
                    } catch (error) {
                        job.error = error.message;
                        if (!sameContext(ctx) || !window.TSimWebSocket.isConnected()) throw error;
                    }
                    if (job.status === 'sent') recordBatchAccess(ctx, file, login, true);
                    progress.value++;
                }
                if (sent.length) {
                    try {
                        await nameRequest(ctx, { ...archiveChange(file), legacy: [], action: 'distribute',
                            name: file.name, recipients: sent });
                    } catch (error) {
                        notes.push(file.name + ': name sync failed');
                        scheduleNameSync();
                    }
                }
            }
        } catch (error) {
            stopped = 'Stopped: ' + error.message;
        } finally {
            body.inert = false;
            const failed = jobs.filter(j => j.status === 'failed');
            const sent = jobs.filter(j => j.status === 'sent').length;
            const summary = 'Sent: ' + sent + ' | Skipped: ' + (jobs.length - failed.length - sent) + ' | Failed or pending: ' + failed.length;
            status.textContent = [summary, stopped, ...notes, ...failed.map(j =>
                j.file.name + ' / ' + j.login + ': ' + (j.error || 'Not attempted'))].filter(Boolean).join('\n');
            byId('cancelHandoutDistribution').textContent = 'Close';
            if (sameContext(ctx)) {
                if (changed.size) renderRoster();
                broadcastKeeperHandoutsChannel();
                refreshKeeperHandoutsList();
                completed(files.filter(file => !failed.some(j => j.file === file)).map(file => file.id));
            }
        }
    }

    async function sendSelectedHandouts() {
        if (!currentHandoutForDistribution) return;
        const context = nameContext();
        const original = currentHandoutForDistribution;
        if ((!context && (original.nameGame || window.loginManager?.getActiveGameState?.()?.gameName)) ||
            (context && (!context.keeper || !matchesOwner(original, context, true)))) {
            alert('This handout does not belong to the active game.');
            return;
        }
        const delivered = [];

        const distributeToAll = document.getElementById('distributeToAll');
        const playerCheckboxes = document.querySelectorAll('.handout-player-checkbox');
        const nameInput = document.getElementById('handoutNameInput');

        const customName = nameInput ? nameInput.value.trim() : currentHandoutForDistribution.name;
        if (!customName || customName.length > 255) {
            alert('Please enter a name for the handout');
            return;
        }

        let recipients = [];
        if (context) {
            recipients = [...chosen.keys()];
        } else if (distributeToAll && distributeToAll.checked) {
            recipients = Array.from(playerCheckboxes).filter(cb => cb.dataset.online === 'true').map(cb => cb.value);
        } else {
            recipients = Array.from(playerCheckboxes)
                .filter(cb => cb.checked)
                .map(cb => cb.value);
        }

        const selfTargets = buildHandoutSelfRecipientTargetSet();
        const seenRecipientTargets = new Set();
        if (!context) recipients = recipients
            .map(resolveHandoutRecipientTargetSession)
            .filter(target => {
                const key = (target || '').toUpperCase();
                if (!key) return false;
                if (selfTargets.has(key)) return false;
                if (shouldHideHandoutRecipient(target)) return false;
                if (seenRecipientTargets.has(key)) return false;
                seenRecipientTargets.add(key);
                return true;
            });

        if (recipients.length === 0) {
            alert('Please select at least one player or check "Send to ALL active players"');
            return;
        }

        const legacyFallbackCheckbox = document.getElementById('handoutCompressionToggle');
        const allowLegacyFallback = legacyFallbackCheckbox ? legacyFallbackCheckbox.checked : true;

        const handoutToSend = {
            ...currentHandoutForDistribution,
            nameGame: context?.game || '',
            nameOwner: context?.gm || '',
            name: customName
        };
        const confirmed = new Map(chosen);

        const progressContainer = document.createElement('div');
        progressContainer.style.cssText = `
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            background: white;
            padding: 30px;
            border-radius: 8px;
            box-shadow: 0 4px 20px rgba(0,0,0,0.3);
            z-index: 35000;
            min-width: 400px;
        `;

        progressContainer.innerHTML = `
            <div style="font-size: 18px; font-weight: bold; margin-bottom: 15px; text-align: center;">Sending Handout</div>
            <div id="progressText" style="font-size: 14px; color: #666; margin-bottom: 10px; text-align: center;">Preparing link distribution...</div>
            <div style="background: #e0e0e0; border-radius: 4px; height: 24px; overflow: hidden;">
                <div id="progressBar" style="background: #4CAF50; height: 100%; width: 0%; transition: width 0.3s;"></div>
            </div>
            <div id="progressPercent" style="font-size: 12px; color: #999; margin-top: 8px; text-align: center;">0%</div>
        `;

        document.body.appendChild(progressContainer);

        let successCount = 0;
        const failedRecipients = [];
        const totalRecipients = recipients.length;

        for (let r = 0; r < recipients.length; r++) {
            const sessionName = recipients[r];
            const sessionDisplay = context ? sessionName : resolveHandoutParticipantDisplayName(sessionName);
            const progressText = document.getElementById('progressText');
            const progressBar = document.getElementById('progressBar');
            const progressPercent = document.getElementById('progressPercent');

            if (progressText) progressText.textContent = `Sending to ${sessionDisplay || sessionName}...`;

            try {
                if (context) {
                    const live = (await fetchRoster(context)).find(row => row.login === sessionName);
                    if (!live || identity(live) !== confirmed.get(sessionName)) throw new Error('Recipient changed');
                }
                const login = await sendHandoutToPlayer(handoutToSend, sessionName, allowLegacyFallback, (current, total) => {
                    const recipientProgress = (r / totalRecipients) * 100;
                    const chunkProgress = (current / total) * (100 / totalRecipients);
                    const totalProgress = recipientProgress + chunkProgress;
                    if (progressBar) progressBar.style.width = totalProgress + '%';
                    if (progressPercent) progressPercent.textContent = Math.round(totalProgress) + '%';
                    if (progressText) progressText.textContent = `Sending to ${sessionDisplay || sessionName}... (${current}/${total})`;
                });
                if (login) delivered.push(login);
                successCount++;
            } catch (error) {
                failedRecipients.push(sessionName);
            }

            const overallProgress = ((r + 1) / totalRecipients) * 100;
            if (progressBar) progressBar.style.width = overallProgress + '%';
            if (progressPercent) progressPercent.textContent = Math.round(overallProgress) + '%';
        }

        progressContainer.remove();

        if (failedRecipients.length > 0) {
            const failedLabels = failedRecipients.map(r => context ? r : resolveHandoutParticipantDisplayName(r) || r);
            const errorMsg = failedRecipients.length === recipients.length
                ? 'Failed to send to: ' + failedLabels.join(', ')
                : `Handout sent to ${successCount} player(s), but failed to send to: ${failedLabels.join(', ')}`;
            alert(errorMsg);
            if (failedRecipients.length === recipients.length) return;
        }

        if (successCount > 0) {
            if (context && !sameContext(context)) return;
            const handouts = loadHandouts(KEEPER_HANDOUTS_KEY, 'keeper');
            const handoutIndex = handouts.findIndex(h => h.id === original.id);
            const handout = handoutIndex !== -1 ? handouts[handoutIndex] : null;

            if (handout) {
                const failedSet = new Set(failedRecipients.map(r => (resolveHandoutRecipientTargetSession(r) || '').toUpperCase()).filter(Boolean));
                const successfulRecipients = recipients.filter(r => !failedSet.has((resolveHandoutRecipientTargetSession(r) || '').toUpperCase()));
                const mergedDistributed = [];
                const mergedKeys = new Set();
                const existingDistributed = Array.isArray(handout.distributedTo) ? handout.distributedTo : [];
                existingDistributed.concat(successfulRecipients).forEach(recipient => {
                    const target = resolveHandoutRecipientTargetSession(recipient);
                    const key = (target || '').toUpperCase();
                    if (!key || mergedKeys.has(key)) return;
                    mergedKeys.add(key);
                    mergedDistributed.push(target);
                });
                handout.distributedTo = mergedDistributed;
                handout.name = customName;
                if (Array.isArray(handoutToSend.distributedLogins)) {
                    const merged = (handout.distributedLogins || []).concat(handoutToSend.distributedLogins);
                    handout.distributedLogins = Array.from(new Set(merged.map(v => sanitizeAccessUsername(v)).filter(Boolean)));
                }
                handouts[handoutIndex] = handout;
                saveHandouts(KEEPER_HANDOUTS_KEY, handouts);
                broadcastKeeperHandoutsChannel();
                if (context) {
                    try {
                        await nameRequest(context, { ...archiveChange(original), action: 'distribute',
                            name: customName, recipients: delivered });
                    } catch (error) {
                        alert('Handout sent, but name sync failed: ' + error.message);
                        scheduleNameSync();
                    }
                }
            }

            refreshKeeperHandoutsList();
            closeHandoutModal();

            if (window.showExperienceNotification) {
                window.showExperienceNotification(`Handout "${customName}" sent to ${context ? delivered.join(', ') : successCount + ' player(s)'}`, '#4CAF50', 'white', 4000);
            }
        }
    }

    // Send handout to player via chat with retry logic
    async function sendWithRetry(message, recipient, retryCount = 0, guard) {
        const MAX_RETRIES = 3;
        const RETRY_DELAY = 1000;

        guard?.check();
        try {
            if (window.sendChatMessageProgrammatic) {
                await window.sendChatMessageProgrammatic(message, recipient);
                return true;
            }
            throw new Error('sendChatMessageProgrammatic not available');
        } catch (error) {
            if (retryCount < MAX_RETRIES) {
                await new Promise(resolve => setTimeout(resolve, RETRY_DELAY * (retryCount + 1)));
                return sendWithRetry(message, recipient, retryCount + 1, guard);
            }
            throw error;
        }
    }

    function getHandoutServerDir(handout) {
        if (handout && handout.serverDir) {
            return normalizeRelativePath(handout.serverDir);
        }
        const path = normalizeRelativePath(handout && handout.serverPath);
        if (!path) return '';
        const idx = path.lastIndexOf('/');
        if (idx <= 0) return '';
        return path.substring(0, idx);
    }

    function buildHandoutLinkPayload(handout) {
        const payloadLogin = sanitizeAccessUsername(handout.loginUsername || getLoginUsername());
        const payloadPath = normalizeRelativePath(handout.serverPath || handout.filePath || '');
        const payloadOrigin = sanitizeOrigin(handout.serverOrigin || getServerOrigin());
        const canonicalFileUrl = (payloadLogin && payloadPath)
            ? buildPublicHandoutUrl(payloadLogin, payloadPath, Date.now(), payloadOrigin)
            : '';
        return {
            type: 'handout_link',
            nameGame: handout.nameGame,
            nameOwner: handout.nameOwner,
            id: handout.id,
            name: handout.name,
            filename: handout.filename || handout.name,
            mimeType: handout.mimeType || guessMimeFromFilename(handout.filename || handout.name),
            timestamp: Date.now(),
            campaign: handout.campaign || 'Unsorted',
            adventure: handout.adventure || 'General',
            chapter: handout.chapter || 'Main',
            storageMode: normalizeHandoutStorageMode(handout.storageMode, 'server-link'),
            filePath: payloadPath || handout.serverPath,
            loginUsername: payloadLogin,
            serverOrigin: payloadOrigin,
            fileUrl: canonicalFileUrl || resolveHandoutAssetUrl(handout, Date.now()) || ''
        };
    }

    async function sendHandoutLinkToPlayer(handout, sessionName, progressCallback, guard) {
        const requesterSession = getSessionNameForLookup() || 'SL';
        const recipientLoginUsername = await resolveSessionLoginUsername(sessionName, requesterSession);
        if (!recipientLoginUsername) {
            throw new Error('Could not resolve recipient login username.');
        }

        const keeperLogin = sanitizeAccessUsername(handout.loginUsername || getLoginUsername());
        if (!keeperLogin) {
            throw new Error('Keeper login username unavailable.');
        }

        const handoutDir = getHandoutServerDir(handout);
        if (!handoutDir) {
            throw new Error('Handout server folder is missing.');
        }

        const mergedLogins = Array.from(new Set(
            [keeperLogin]
                .concat(Array.isArray(handout.distributedLogins) ? handout.distributedLogins : [])
                .concat([recipientLoginUsername])
                .map(v => sanitizeAccessUsername(v))
                .filter(Boolean)
        ));

        guard?.check();
        await writeAccessFile(handoutDir, mergedLogins, {
            filePriority: 'foreground', fileOrigin: 'coc:handout-access', fileDeadlineMs: 8000
        });
        handout.loginUsername = keeperLogin;
        handout.distributedLogins = mergedLogins;
        guard?.granted(mergedLogins);

        const payload = buildHandoutLinkPayload(handout);
        const message = 'HANDOUT:' + JSON.stringify(payload);
        await sendWithRetry(message, sessionName, 0, guard);
        if (progressCallback) progressCallback(1, 1);
        return recipientLoginUsername;
    }

    async function sendLegacyInlineHandout(handout, sessionName, progressCallback, guard) {
        const mimeType = handout.mimeType || guessMimeFromFilename(handout.filename || handout.name);
        if (!isImageMime(mimeType, handout) || !handout.imageData) {
            throw new Error('Legacy inline fallback only supports image handouts with embedded data.');
        }

        let imageToSend = handout.imageData;
        try {
            imageToSend = await compressImage(handout.imageData, 500, 750, 0.4);
        } catch (e) {
            imageToSend = handout.imageData;
        }

        const payload = {
            type: 'handout',
            nameGame: handout.nameGame,
            nameOwner: handout.nameOwner,
            id: handout.id,
            name: handout.name,
            imageData: imageToSend,
            mimeType: mimeType,
            campaign: handout.campaign || 'Unsorted',
            adventure: handout.adventure || 'General',
            chapter: handout.chapter || 'Main',
            timestamp: Date.now()
        };

        const fullMessage = JSON.stringify(payload);
        if (fullMessage.length <= 3000) {
            await sendWithRetry('HANDOUT:' + fullMessage, sessionName, 0, guard);
            if (progressCallback) progressCallback(1, 1);
            return;
        }

        const CHUNK_SIZE = 2500;
        const chunks = [];
        for (let i = 0; i < fullMessage.length; i += CHUNK_SIZE) {
            chunks.push(fullMessage.substring(i, i + CHUNK_SIZE));
        }

        const failedChunks = [];
        for (let i = 0; i < chunks.length; i++) {
            guard?.check();
            const chunkMessage = `HANDOUT_CHUNK:${JSON.stringify({
                id: handout.id,
                chunkIndex: i,
                totalChunks: chunks.length,
                data: chunks[i]
            })}`;

            try {
                await sendWithRetry(chunkMessage, sessionName, 0, guard);
            } catch (error) {
                failedChunks.push(i);
            }

            if (progressCallback) progressCallback(i + 1, chunks.length);
            await new Promise(resolve => setTimeout(resolve, 200));
        }

        if (failedChunks.length > 0) {
            throw new Error(`Failed to send ${failedChunks.length} of ${chunks.length} legacy chunks`);
        }
    }

    async function sendHandoutToPlayer(handout, sessionName, allowLegacyFallback = true, progressCallback = null, guard) {
        const normalized = normalizeHandoutRecord(handout, 'keeper');
        const canUseServerLink = isServerStoredHandout(normalized) && !!normalizeRelativePath(normalized.serverPath);

        if (canUseServerLink) {
            try {
                const login = await sendHandoutLinkToPlayer(normalized, sessionName, progressCallback, guard);
                handout.loginUsername = normalized.loginUsername;
                handout.distributedLogins = normalized.distributedLogins;
                return login;
            } catch (error) {
                if (!allowLegacyFallback || (guard && isGeneratedPlaceholderDataUrl(normalized.imageData))) {
                    throw error;
                }
            }
        }

        const login = nameContext() ? await resolveSessionLoginUsername(sessionName, getSessionNameForLookup()) : '';
        await sendLegacyInlineHandout(normalized, sessionName, progressCallback, guard);
        return login;
    }

    // Handle incoming handout chunk (player side)
    function handleIncomingHandoutChunk(chunkData, options = {}) {
        const { id, chunkIndex, totalChunks, data } = chunkData;
        const suppressNotification = !!(options && options.suppressNotification);

        if (!handoutChunks[id]) {
            handoutChunks[id] = {
                chunks: new Array(totalChunks),
                received: 0,
                totalChunks: totalChunks,
                suppressNotification: suppressNotification
            };
        } else if (suppressNotification) {
            handoutChunks[id].suppressNotification = true;
        }

        const isNewChunk = !handoutChunks[id].chunks[chunkIndex];
        handoutChunks[id].chunks[chunkIndex] = data;

        if (isNewChunk) {
            handoutChunks[id].received++;
        }

        if (handoutChunks[id].received === totalChunks) {
            try {
                const fullMessage = handoutChunks[id].chunks.join('');
                const handoutData = JSON.parse(fullMessage);
                const chunkSuppressNotification = !!handoutChunks[id].suppressNotification;
                delete handoutChunks[id];
                handleIncomingHandout(handoutData, { suppressNotification: chunkSuppressNotification });
            } catch (e) {
                delete handoutChunks[id];
            }
        }
    }

    // Handle incoming handout (player side)
    function handleIncomingHandout(handoutData, options = {}) {
        if (!handoutData || typeof handoutData !== 'object') {
            return;
        }
        const suppressNotification = !!(options && options.suppressNotification);

        const incomingType = (handoutData.type || '').toString().toLowerCase();
        const isLinkPayload = incomingType === 'handout_link' || !!handoutData.filePath || !!handoutData.serverPath;

        const normalized = normalizeHandoutRecord(handoutData, 'player');
        // A chat payload never carries the recipient's private title or trusted revisions.
        normalized.privateName = normalized.gmName = '';
        normalized.aliasRevision = normalized.nameRevision = 0;
        const context = nameContext();
        if (context && normalized.nameGame && !matchesOwner(normalized, context, false)) return;
        normalized.fromKeeper = true;
        normalized.timestamp = parseInt(handoutData.timestamp, 10) || Date.now();
        normalized.uploadedAt = normalized.timestamp;
        normalized.storageMode = isLinkPayload
            ? normalizeHandoutStorageMode(handoutData.storageMode || normalized.storageMode, 'server-link')
            : normalizeHandoutStorageMode(normalized.storageMode, 'legacy-inline');
        normalized.serverPath = normalizeRelativePath(handoutData.filePath || handoutData.serverPath || normalized.serverPath);
        normalized.serverOrigin = sanitizeOrigin(handoutData.serverOrigin || normalized.serverOrigin || '');
        normalized.fileUrl = sanitizePublicFileUrl(handoutData.fileUrl || handoutData.publicUrl || normalized.fileUrl || '');
        normalized.loginUsername = sanitizeAccessUsername(handoutData.loginUsername || normalized.loginUsername);
        normalized.mimeType = handoutData.mimeType || normalized.mimeType || guessMimeFromFilename(handoutData.filename || handoutData.name);
        normalized.campaign = sanitizeDisplayScope(handoutData.campaign || normalized.campaign, 'Unsorted');
        normalized.adventure = sanitizeDisplayScope(handoutData.adventure || normalized.adventure, 'General');
        normalized.chapter = sanitizeDisplayScope(handoutData.chapter || normalized.chapter, 'Main');
        normalized.inlineData = normalized.inlineData || (isLinkPayload ? '' : (normalized.imageData || ''));
        const popupDedupKey = buildHandoutPopupDedupKey(normalized);
        const alreadySeenPopup = hasSeenHandoutPopup(popupDedupKey);

        if (!normalized.imageData) {
            normalized.imageData = buildMediaPlaceholderDataUrl(normalized.mimeType);
        }

        const handouts = loadHandouts(PLAYER_HANDOUTS_KEY, 'player');
        const existingIndex = handouts.findIndex(h => h.id === normalized.id);
        if (existingIndex !== -1) {
            const current = handouts[existingIndex];
            if (!current.fromKeeper || (current.nameGame && normalized.nameGame &&
                (current.nameGame !== normalized.nameGame || current.nameOwner !== normalized.nameOwner))) return;
            if (suppressNotification && normalized.timestamp <= current.timestamp) return;
            if (current.loginUsername && normalized.loginUsername && current.loginUsername !== normalized.loginUsername) return;
            const merged = {
                ...current,
                ...normalized,
                nameGame: current.nameGame || normalized.nameGame,
                nameOwner: current.nameOwner || normalized.nameOwner,
                nameRevision: current.nameRevision,
                aliasRevision: current.aliasRevision,
                privateName: current.privateName,
                gmName: current.gmName,
                name: current.privateName || current.gmName || normalized.name
            };
            if (!normalized.serverPath && current.serverPath) {
                merged.serverPath = current.serverPath;
            }
            if (!normalized.serverOrigin && current.serverOrigin) {
                merged.serverOrigin = current.serverOrigin;
            }
            if (!normalized.fileUrl && current.fileUrl) {
                merged.fileUrl = current.fileUrl;
            }
            if (!normalized.loginUsername && current.loginUsername) {
                merged.loginUsername = current.loginUsername;
            }
            if (current.imageData && current.imageData !== buildMediaPlaceholderDataUrl(current.mimeType) && !isImageMime(normalized.mimeType, normalized)) {
                merged.imageData = current.imageData;
            }
            if (current.inlineData && !normalized.inlineData) {
                merged.inlineData = current.inlineData;
            }
            handouts[existingIndex] = normalizeHandoutRecord(merged, 'player');
        } else {
            handouts.push(normalizeHandoutRecord(normalized, 'player'));
        }

        saveHandouts(PLAYER_HANDOUTS_KEY, handouts);
        scheduleNameSync();
        refreshScopeOptionLists();
        refreshPlayerHandoutsList();

        if (typeof window.broadcastToIpcChannel === 'function') {
            window.broadcastToIpcChannel('player-handouts', {
                type: 'handouts-update',
                handouts: loadHandouts(PLAYER_HANDOUTS_KEY, 'player')
            });
        }

        if (popupDedupKey) {
            markSeenHandoutPopup(popupDedupKey);
        }

        if (!suppressNotification && !alreadySeenPopup && window.showExperienceNotification) {
            const scopeText = `${normalized.campaign} / ${normalized.adventure} / ${normalized.chapter}`;
            const sourceText = isLinkPayload ? 'Link update received' : 'Handout received';
            window.showExperienceNotification(
                `${sourceText}\n\n"${normalized.name}"\n${scopeText}\n\nCheck Tools > Received Handouts`,
                '#2196F3', 'white', 8000
            );
        }
    }

    function resolveHandoutAssetUrl(handout, token) {
        const candidates = getHandoutAssetUrlCandidates(handout, token || Date.now());
        logHandoutUrlDebug(handout, 'resolveHandoutAssetUrl', candidates, {
            selectedUrl: candidates.length ? candidates[0] : ''
        });
        return candidates.length ? candidates[0] : '';
    }

    function getHandoutChunkedCacheKey(handout) {
        const id = (handout && handout.id) ? handout.id : '';
        const timestamp = (handout && handout.timestamp) ? handout.timestamp : '';
        const login = sanitizeAccessUsername(handout && handout.loginUsername || '');
        const path = normalizeRelativePath(handout && handout.serverPath || '');
        return `${id}|${timestamp}|${login}|${path}`;
    }

    function getHandoutAssetUrlCandidates(handout, token) {
        if (!handout || normalizeHandoutStorageMode(handout.storageMode, '') !== 'server-link') {
            logHandoutUrlDebug(handout, 'getHandoutAssetUrlCandidates:skipped', [], {
                reason: 'not_server_link'
            });
            return [];
        }

        const urls = [];
        const requestToken = token || handout.timestamp || Date.now();

        const explicitUrl = appendUrlVersionToken(handout.fileUrl || handout.publicUrl || '', requestToken);
        if (explicitUrl) {
            urls.push(explicitUrl);
        }

        const loginUsername = sanitizeAccessUsername(handout.loginUsername || '');
        const serverPath = normalizeRelativePath(handout.serverPath || '');
        if (!loginUsername || !serverPath) {
            const partialUrls = uniqueValues(urls);
            logHandoutUrlDebug(handout, 'getHandoutAssetUrlCandidates:partial', partialUrls, {
                reason: 'missing_login_or_server_path',
                loginUsername: loginUsername,
                serverPath: serverPath
            });
            return partialUrls;
        }

        const senderOrigin = sanitizeOrigin(handout.serverOrigin || '');
        const currentServerOrigin = sanitizeOrigin(getServerOrigin());
        const pageOrigin = sanitizeOrigin(window.location.origin);
        const isGMOnPlayerPort = !!(
            window.loginManager &&
            typeof window.loginManager.isGM === 'function' &&
            window.loginManager.isGM() &&
            (window.location.port || '').toString().endsWith('81')
        );
        const swappedSenderOrigin = isGMOnPlayerPort ? '' : swapCommonLocalPort(senderOrigin);
        const swappedCurrentOrigin = isGMOnPlayerPort ? '' : swapCommonLocalPort(currentServerOrigin);

        const candidateOrigins = uniqueValues([
            senderOrigin,
            currentServerOrigin,
            pageOrigin,
            swappedSenderOrigin,
            swappedCurrentOrigin
        ]);

        candidateOrigins.forEach((originValue) => {
            const candidate = buildPublicHandoutUrl(loginUsername, serverPath, requestToken, originValue);
            if (candidate) urls.push(candidate);
        });
        const uniqueUrls = uniqueValues(urls);
        logHandoutUrlDebug(handout, 'getHandoutAssetUrlCandidates', uniqueUrls, {
            requestToken: requestToken,
            candidateOrigins: candidateOrigins
        });
        return uniqueUrls;
    }

    function getHandoutLinkedBlobCacheKey(handout) {
        return getHandoutChunkedCacheKey(handout);
    }

    async function resolveLinkedHandoutBlobUrl(handout, token) {
        if (!handout || normalizeHandoutStorageMode(handout.storageMode, '') !== 'server-link') return '';

        const cacheKey = getHandoutLinkedBlobCacheKey(handout);
        if (cacheKey && handoutLinkedBlobUrlCache[cacheKey]) {
            return handoutLinkedBlobUrlCache[cacheKey];
        }
        if (cacheKey && handoutLinkedBlobUrlPromiseByKey[cacheKey]) {
            return handoutLinkedBlobUrlPromiseByKey[cacheKey];
        }

        const requestUrls = getHandoutAssetUrlCandidates(handout, token || handout.timestamp || Date.now());
        if (!requestUrls.length) {
            logHandoutUrlDebug(handout, 'resolveLinkedHandoutBlobUrl:no_urls', [], {});
            return '';
        }

        const promise = (async () => {
            for (let i = 0; i < requestUrls.length; i++) {
                const requestUrl = requestUrls[i];
                logHandoutUrlDebug(handout, 'resolveLinkedHandoutBlobUrl:try', requestUrls, {
                    attemptIndex: i,
                    requestUrl: requestUrl
                });
                try {
                    const response = await fetch(requestUrl, {
                        method: 'GET',
                        mode: 'cors',
                        credentials: 'include',
                        cache: 'no-store'
                    });
                    if (!response.ok) {
                        logHandoutUrlDebug(handout, 'resolveLinkedHandoutBlobUrl:not_ok', requestUrls, {
                            attemptIndex: i,
                            requestUrl: requestUrl,
                            status: response.status
                        });
                        continue;
                    }
                    const blob = await response.blob();
                    logHandoutUrlDebug(handout, 'resolveLinkedHandoutBlobUrl:success', requestUrls, {
                        attemptIndex: i,
                        requestUrl: requestUrl,
                        status: response.status,
                        blobSize: blob && typeof blob.size === 'number' ? blob.size : 0
                    });
                    return URL.createObjectURL(blob);
                } catch (e) {
                    logHandoutUrlDebug(handout, 'resolveLinkedHandoutBlobUrl:error', requestUrls, {
                        attemptIndex: i,
                        requestUrl: requestUrl,
                        message: (e && e.message) ? e.message : String(e || '')
                    });
                }
            }
            logHandoutUrlDebug(handout, 'resolveLinkedHandoutBlobUrl:failed', requestUrls, {});
            throw new Error('Failed to fetch linked handout');
        })();

        if (cacheKey) {
            handoutLinkedBlobUrlPromiseByKey[cacheKey] = promise;
        }

        try {
            const blobUrl = await promise;
            if (cacheKey) {
                handoutLinkedBlobUrlCache[cacheKey] = blobUrl;
            }
            return blobUrl;
        } finally {
            if (cacheKey) {
                delete handoutLinkedBlobUrlPromiseByKey[cacheKey];
            }
        }
    }

    async function resolveChunkedHandoutDataUrl(handout, token) {
        if (!handout || !isServerChunkedHandout(handout)) return '';

        const cacheKey = getHandoutChunkedCacheKey(handout);
        if (cacheKey && handoutChunkedDataUrlCache[cacheKey]) {
            return handoutChunkedDataUrlCache[cacheKey];
        }
        if (cacheKey && handoutChunkedDataUrlPromiseByKey[cacheKey]) {
            return handoutChunkedDataUrlPromiseByKey[cacheKey];
        }

        const loginUsername = sanitizeAccessUsername(handout.loginUsername || '');
        const manifestPath = normalizeRelativePath(handout.serverPath || '');
        const origin = sanitizeOrigin(handout.serverOrigin || '');
        if (!loginUsername || !manifestPath) return '';

        const requestToken = token || handout.timestamp || Date.now();
        const manifestUrl = buildPublicHandoutUrl(loginUsername, manifestPath, requestToken, origin);
        if (!manifestUrl) return '';

        const promise = (async () => {
            const manifestResponse = await fetch(manifestUrl, { method: 'GET', mode: 'cors', credentials: 'include', cache: 'no-store' });
            if (!manifestResponse.ok) {
                throw new Error('Failed to fetch handout manifest');
            }

            let manifest;
            try {
                manifest = JSON.parse(await manifestResponse.text());
            } catch (e) {
                throw new Error('Invalid handout manifest');
            }

            const partNames = Array.isArray(manifest && manifest.parts) ? manifest.parts : [];
            if (!partNames.length) {
                throw new Error('Manifest has no parts');
            }

            const baseDir = normalizeRelativePath((manifest && manifest.baseDir) || getHandoutServerDir(handout));
            if (!baseDir) {
                throw new Error('Manifest missing base directory');
            }

            let combinedBase64 = '';
            for (let i = 0; i < partNames.length; i++) {
                const partName = sanitizePathSegment(partNames[i], 160);
                const partPath = normalizeRelativePath(`${baseDir}/${partName}`);
                if (!partPath) {
                    throw new Error('Invalid handout chunk path');
                }
                const partUrl = buildPublicHandoutUrl(loginUsername, partPath, requestToken, origin);
                if (!partUrl) {
                    throw new Error('Failed to build handout chunk URL');
                }
                const partResponse = await fetch(partUrl, { method: 'GET', mode: 'cors', credentials: 'include', cache: 'no-store' });
                if (!partResponse.ok) {
                    throw new Error('Failed to fetch handout chunk');
                }
                const partText = await partResponse.text();
                combinedBase64 += (partText || '').replace(/\s+/g, '');
            }

            if (!combinedBase64) {
                throw new Error('Chunked handout reassembly produced no data');
            }

            const resolvedMime = normalizeMimeType((manifest && manifest.mimeType) || handout.mimeType || guessMimeFromFilename(handout.filename || handout.name)) || 'application/octet-stream';
            return `data:${resolvedMime};base64,${combinedBase64}`;
        })();

        if (cacheKey) {
            handoutChunkedDataUrlPromiseByKey[cacheKey] = promise;
        }

        try {
            const dataUrl = await promise;
            if (cacheKey) {
                handoutChunkedDataUrlCache[cacheKey] = dataUrl;
            }
            return dataUrl;
        } finally {
            if (cacheKey) {
                delete handoutChunkedDataUrlPromiseByKey[cacheKey];
            }
        }
    }

    function getInlineHandoutDataUrl(handout) {
        if (!handout) return '';
        const inline = (handout.inlineData || '').toString();
        if (inline.startsWith('data:')) {
            return inline;
        }
        const imageData = (handout.imageData || '').toString();
        if (imageData.startsWith('data:') && !isGeneratedPlaceholderDataUrl(imageData)) {
            return imageData;
        }
        return '';
    }

    function resolveHandoutMediaUrl(handout, token) {
        const inline = getInlineHandoutDataUrl(handout);
        if (inline) return inline;
        if (isServerChunkedHandout(handout)) return '';
        return resolveHandoutAssetUrl(handout, token || Date.now());
    }

    async function resolveHandoutMediaUrlAsync(handout, token) {
        const inline = getInlineHandoutDataUrl(handout);
        if (inline) return inline;
        if (isServerChunkedHandout(handout)) {
            try {
                return await resolveChunkedHandoutDataUrl(handout, token || Date.now());
            } catch (e) {
                return '';
            }
        }
        if (normalizeHandoutStorageMode(handout && handout.storageMode, '') === 'server-link') {
            const directUrl = resolveHandoutAssetUrl(handout, token || Date.now());
            try {
                const blobUrl = await resolveLinkedHandoutBlobUrl(handout, token || Date.now());
                return blobUrl || directUrl;
            } catch (e) {
                return directUrl;
            }
        }
        return resolveHandoutAssetUrl(handout, token || Date.now());
    }

    function getHandoutThumbnailSource(handout) {
        if (isImageMime(handout && handout.mimeType, handout)) {
            const inline = getInlineHandoutDataUrl(handout);
            if (inline && inline.startsWith('data:image/')) {
                return inline;
            }
            if (isServerChunkedHandout(handout)) {
                return handout.imageData || buildMediaPlaceholderDataUrl(handout && handout.mimeType);
            }
            const candidates = getHandoutAssetUrlCandidates(handout, handout && handout.timestamp ? handout.timestamp : Date.now());
            if (candidates.length) {
                return candidates[0];
            }
        }
        return handout.imageData || buildMediaPlaceholderDataUrl(handout && handout.mimeType);
    }

    function decodeDataUrlText(dataUrl) {
        const value = (dataUrl || '').toString();
        const commaIndex = value.indexOf(',');
        if (!value.startsWith('data:') || commaIndex < 0) return '';
        const metadata = value.substring(0, commaIndex).toLowerCase();
        const payload = value.substring(commaIndex + 1);
        try {
            if (metadata.includes(';base64')) {
                const binary = atob(payload);
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) {
                    bytes[i] = binary.charCodeAt(i);
                }
                try {
                    return new TextDecoder('utf-8').decode(bytes);
                } catch (e) {
                    return binary;
                }
            }
            return decodeURIComponent(payload.replace(/\+/g, '%20'));
        } catch (e) {
            return '';
        }
    }

    function buildTextPreviewSnippet(rawText) {
        const text = (rawText || '').toString().replace(/\r\n/g, '\n').trim();
        if (!text) return '[No preview available]';
        const lines = text.split('\n').slice(0, 10);
        let preview = lines.join('\n');
        if (preview.length > 700) {
            preview = preview.substring(0, 700) + '...';
        } else if (text.length > preview.length) {
            preview += '\n...';
        }
        return preview;
    }

    async function resolveTextPreview(handout) {
        if (!handout) return '[No preview available]';
        const cacheKey = `${handout.id || ''}|${handout.timestamp || ''}`;
        if (cacheKey && handoutTextPreviewCache[cacheKey]) {
            return handoutTextPreviewCache[cacheKey];
        }

        let previewText = '';
        const inline = getInlineHandoutDataUrl(handout);
        if (inline && inline.startsWith('data:')) {
            previewText = decodeDataUrlText(inline);
        } else {
            const mediaUrl = await resolveHandoutMediaUrlAsync(handout, handout.timestamp || Date.now());
            if (mediaUrl) {
                try {
                    if (mediaUrl.startsWith('data:')) {
                        previewText = decodeDataUrlText(mediaUrl);
                    } else {
                        const response = await fetch(mediaUrl, { method: 'GET', mode: 'cors', credentials: 'include', cache: 'no-store' });
                        if (response.ok) {
                            previewText = await response.text();
                        }
                    }
                } catch (e) {
                    previewText = '';
                }
            }
        }

        const snippet = buildTextPreviewSnippet(previewText);
        if (cacheKey) {
            handoutTextPreviewCache[cacheKey] = snippet;
        }
        return snippet;
    }

    function buildMediaPreviewElement(handout, { openOnClick = false } = {}) {
        const kind = handoutMediaKind(handout);

        if (kind === 'video') {
            const video = document.createElement('video');
            video.className = 'handout-preview handout-preview-video';
            video.controls = true;
            video.preload = 'metadata';
            const initialVideoSrc = resolveHandoutMediaUrl(handout, handout.timestamp || Date.now()) || '';
            video.src = initialVideoSrc;
            if (!initialVideoSrc && isServerChunkedHandout(handout)) {
                resolveHandoutMediaUrlAsync(handout, handout.timestamp || Date.now()).then((resolved) => {
                    if (resolved) video.src = resolved;
                }).catch(() => {});
            }
            video.onloadedmetadata = () => {
                if (video.duration === Infinity || Number.isNaN(video.duration)) {
                    video.currentTime = 0;
                }
            };
            video.onerror = () => {
                video.poster = buildMediaPlaceholderDataUrl(handout && handout.mimeType);
            };
            return video;
        }

        if (kind === 'audio') {
            const wrapper = document.createElement('div');
            wrapper.className = 'handout-preview handout-preview-audio-wrap';

            const label = document.createElement('div');
            label.className = 'handout-preview-audio-label';
            label.textContent = 'Audio preview';

            const audio = document.createElement('audio');
            audio.className = 'handout-preview-audio';
            audio.controls = true;
            audio.preload = 'metadata';
            const initialAudioSrc = resolveHandoutMediaUrl(handout, handout.timestamp || Date.now()) || '';
            audio.src = initialAudioSrc;
            if (!initialAudioSrc && isServerChunkedHandout(handout)) {
                resolveHandoutMediaUrlAsync(handout, handout.timestamp || Date.now()).then((resolved) => {
                    if (resolved) audio.src = resolved;
                }).catch(() => {});
            }

            wrapper.appendChild(label);
            wrapper.appendChild(audio);
            return wrapper;
        }

        if (kind === 'text') {
            const textPreview = document.createElement('div');
            textPreview.className = 'handout-preview handout-preview-text';
            textPreview.textContent = 'Loading text preview...';
            resolveTextPreview(handout).then((snippet) => {
                textPreview.textContent = snippet || '[No preview available]';
            });
            if (openOnClick) {
                textPreview.style.cursor = 'pointer';
                textPreview.addEventListener('click', () => openHandoutContent(handout));
            }
            return textPreview;
        }

        const img = document.createElement('img');
        img.className = 'handout-preview handout-preview-image';
        const candidateUrls = getHandoutAssetUrlCandidates(handout, handout && handout.timestamp ? handout.timestamp : Date.now());
        let candidateIndex = 0;
        img.src = candidateUrls.length ? candidateUrls[0] : getHandoutThumbnailSource(handout);
        img.alt = handout && handout.name ? handout.name : 'Handout preview';
        if (isServerChunkedHandout(handout) || normalizeHandoutStorageMode(handout && handout.storageMode, '') === 'server-link') {
            resolveHandoutMediaUrlAsync(handout, handout.timestamp || Date.now()).then((resolved) => {
                if (resolved && img.dataset.fallbackApplied !== '1') {
                    img.src = resolved;
                }
            }).catch(() => {});
        }
        img.onerror = () => {
            if (candidateUrls.length && candidateIndex < (candidateUrls.length - 1)) {
                candidateIndex += 1;
                img.src = candidateUrls[candidateIndex];
                return;
            }
            if (img.dataset.fallbackApplied === '1') return;
            img.dataset.fallbackApplied = '1';
            resolveHandoutMediaUrlAsync(handout, Date.now()).then((resolved) => {
                if (resolved && resolved !== img.src && (resolved.startsWith('blob:') || resolved.startsWith('data:'))) {
                    img.src = resolved;
                    return;
                }
                img.src = buildMediaPlaceholderDataUrl(handout && handout.mimeType);
            }).catch(() => {
                img.src = buildMediaPlaceholderDataUrl(handout && handout.mimeType);
            });
        };
        if (openOnClick) {
            img.style.cursor = 'pointer';
            img.onclick = () => openHandoutContent(handout);
        }
        return img;
    }

    function dataUrlToBlob(dataUrl) {
        const value = (dataUrl || '').toString();
        const commaIndex = value.indexOf(',');
        if (!value.startsWith('data:') || commaIndex < 0) return null;

        const metadata = value.substring(5, commaIndex);
        const payload = value.substring(commaIndex + 1);
        const mime = normalizeMimeType(metadata.split(';')[0]) || 'application/octet-stream';
        const isBase64 = metadata.toLowerCase().includes(';base64');

        try {
            if (isBase64) {
                const binary = atob(payload);
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) {
                    bytes[i] = binary.charCodeAt(i);
                }
                return new Blob([bytes], { type: mime });
            }
            return new Blob([decodeURIComponent(payload.replace(/\+/g, '%20'))], { type: mime });
        } catch (e) {
            return null;
        }
    }

    async function openHandoutContent(handout) {
        if (!handout) return;

        if (isImageMime(handout.mimeType, handout)) {
            viewHandoutFullscreen(handout);
            return;
        }

        const mediaUrl = await resolveHandoutMediaUrlAsync(handout, Date.now());
        if (mediaUrl) {
            if (mediaUrl.startsWith('data:')) {
                const blob = dataUrlToBlob(mediaUrl);
                if (blob) {
                    const blobUrl = URL.createObjectURL(blob);
                    window.open(blobUrl, '_blank', 'noopener,noreferrer');
                    setTimeout(() => URL.revokeObjectURL(blobUrl), 120000);
                } else {
                    window.open(mediaUrl, '_blank', 'noopener,noreferrer');
                }
            } else {
                window.open(mediaUrl, '_blank', 'noopener,noreferrer');
            }
            return;
        }

        if (window.showExperienceNotification) {
            window.showExperienceNotification('Handout content is not directly viewable in this format.', '#FF9800', 'white', 3000);
        }
    }

    // Refresh player's handouts list
    function refreshPlayerHandoutsList() {
        const listContainer = document.getElementById('playerHandoutsList');
        if (!listContainer) return;

        const handouts = loadHandouts(PLAYER_HANDOUTS_KEY, 'player');
        const filter = getPlayerFilterFromInputs();
        const visible = handouts.filter(h => matchesScope(h, filter));
        refreshHandoutHeaderBadges();
        refreshScopeOptionLists();

        if (handouts.length === 0) {
            listContainer.innerHTML = '<div style="padding: 10px; color: #888; font-style: italic;">No handouts received yet.</div>';
            return;
        }

        if (visible.length === 0) {
            listContainer.innerHTML = '<div style="padding: 10px; color: #888; font-style: italic;">No handouts match the selected campaign filter.</div>';
            return;
        }

        listContainer.innerHTML = '';
        visible.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

        visible.forEach(handout => {
            const item = document.createElement('div');
            item.className = 'handout-item';

            const previewElement = buildMediaPreviewElement(handout, { openOnClick: true });

            const name = document.createElement('div');
            name.className = 'handout-item-name';
            const typeLabel = handoutMediaKind(handout).toUpperCase();
            name.textContent = `${handout.name} [${typeLabel}]`;

            const scopeInfo = document.createElement('div');
            scopeInfo.style.cssText = 'font-size: 11px; color: #666; margin-bottom: 4px;';
            scopeInfo.textContent = getHandoutScopeLabel(handout);

            const receivedInfo = document.createElement('div');
            receivedInfo.style.cssText = 'font-size: 11px; color: #666; margin-bottom: 5px;';
            const receivedDate = new Date(handout.timestamp || Date.now());
            const sourceText = handout.fromKeeper ? 'Keeper' : 'Local';
            receivedInfo.textContent = `Received: ${receivedDate.toLocaleString()} (${sourceText})`;

            const actions = document.createElement('div');
            actions.className = 'handout-item-actions';

            const openBtn = document.createElement('button');
            openBtn.className = 'handout-distribute-btn';
            openBtn.textContent = 'Open';
            openBtn.onclick = () => openHandoutContent(handout);

            const exportBtn = document.createElement('button');
            exportBtn.className = 'handout-distribute-btn';
            exportBtn.textContent = 'Save';
            exportBtn.onclick = () => downloadPlayerHandout(handout);

            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'handout-delete-btn';
            deleteBtn.textContent = 'Delete';
            deleteBtn.onclick = () => deletePlayerHandout(handout.id);

            actions.appendChild(openBtn);
            actions.appendChild(exportBtn);
            actions.appendChild(deleteBtn);

            item.appendChild(previewElement);
            item.appendChild(name);
            item.appendChild(scopeInfo);
            item.appendChild(receivedInfo);
            item.appendChild(actions);
            listContainer.appendChild(item);
        });
    }

    // Self-healing check: ensure handouts are displayed when panel is visible
    // This runs periodically to fix any DOM inconsistencies that might cause handouts to "disappear"
    function ensureHandoutsDisplayed() {
        // Check player handouts panel
        const playerPanel = document.getElementById('playerHandoutsPanel');
        const playerList = document.getElementById('playerHandoutsList');
        if (playerPanel && playerList) {
            const computedStyle = window.getComputedStyle(playerPanel);
            const isVisible = computedStyle.display !== 'none' && playerPanel.style.display !== 'none';

            if (isVisible) {
                const filter = getPlayerFilterFromInputs();
                const handouts = loadHandouts(PLAYER_HANDOUTS_KEY, 'player').filter(h => matchesScope(h, filter));
                const displayedCount = playerList.querySelectorAll('.handout-item').length;

                // If localStorage has handouts but display doesn't match, refresh
                if (handouts.length > 0 && displayedCount !== handouts.length) {
                    refreshPlayerHandoutsList();
                }
            }
        }

    }

    // Start self-healing check (every 5 seconds)
    setInterval(ensureHandoutsDisplayed, 5000);

    // View handout in fullscreen with zoom and pan
    function viewHandoutFullscreen(handout) {
        const overlay = document.createElement('div');
        overlay.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0, 0, 0, 0.95);
            z-index: 30000;
            display: flex;
            flex-direction: column;
            overflow: hidden;
        `;

        const imageContainer = document.createElement('div');
        imageContainer.style.cssText = `
            flex: 1;
            display: flex;
            justify-content: center;
            align-items: center;
            overflow: hidden;
            position: relative;
            cursor: grab;
        `;

        const img = document.createElement('img');
        const fullscreenCandidates = getHandoutAssetUrlCandidates(handout, Date.now());
        let fullscreenCandidateIndex = 0;
        const remoteImage = fullscreenCandidates.length ? fullscreenCandidates[0] : resolveHandoutMediaUrl(handout, Date.now());
        img.src = remoteImage || handout.imageData || buildMediaPlaceholderDataUrl(handout && handout.mimeType);
        if (isServerChunkedHandout(handout) || normalizeHandoutStorageMode(handout && handout.storageMode, '') === 'server-link') {
            resolveHandoutMediaUrlAsync(handout, Date.now()).then((resolved) => {
                if (resolved) {
                    img.src = resolved;
                }
            }).catch(() => {});
        }
        img.dataset.fullscreenFallbackTried = '0';
        img.onerror = () => {
            if (fullscreenCandidates.length && fullscreenCandidateIndex < (fullscreenCandidates.length - 1)) {
                fullscreenCandidateIndex += 1;
                img.src = fullscreenCandidates[fullscreenCandidateIndex];
                return;
            }
            if (img.dataset.fullscreenFallbackTried === '1') {
                img.onerror = null;
                img.src = buildMediaPlaceholderDataUrl(handout && handout.mimeType);
                return;
            }
            img.dataset.fullscreenFallbackTried = '1';
            resolveHandoutMediaUrlAsync(handout, Date.now()).then((resolved) => {
                if (resolved && resolved !== img.src && (resolved.startsWith('blob:') || resolved.startsWith('data:'))) {
                    img.src = resolved;
                    return;
                }
                img.onerror = null;
                img.src = buildMediaPlaceholderDataUrl(handout && handout.mimeType);
            }).catch(() => {
                img.onerror = null;
                img.src = buildMediaPlaceholderDataUrl(handout && handout.mimeType);
            });
        };
        img.style.cssText = `
            max-width: 100%;
            max-height: 100%;
            border-radius: 8px;
            transition: transform 0.1s ease-out;
            user-select: none;
            -webkit-user-drag: none;
        `;

        let scale = 1;
        let translateX = 0;
        let translateY = 0;
        let isDragging = false;
        let startX = 0;
        let startY = 0;
        let startTranslateX = 0;
        let startTranslateY = 0;

        function updateTransform() {
            img.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
        }

        imageContainer.addEventListener('wheel', (e) => {
            e.preventDefault();
            e.stopPropagation();

            const delta = e.deltaY > 0 ? 0.9 : 1.1;
            const newScale = Math.min(Math.max(0.5, scale * delta), 5);

            if (newScale !== scale) {
                scale = newScale;
                updateTransform();
            }
        }, { passive: false });

        imageContainer.addEventListener('mousedown', (e) => {
            if (scale > 1) {
                isDragging = true;
                startX = e.clientX;
                startY = e.clientY;
                startTranslateX = translateX;
                startTranslateY = translateY;
                imageContainer.style.cursor = 'grabbing';
                e.preventDefault();
            }
        });

        document.addEventListener('mousemove', (e) => {
            if (isDragging) {
                translateX = startTranslateX + (e.clientX - startX);
                translateY = startTranslateY + (e.clientY - startY);
                updateTransform();
            }
        });

        document.addEventListener('mouseup', () => {
            if (isDragging) {
                isDragging = false;
                imageContainer.style.cursor = 'grab';
            }
        });

        // Touch support for mobile
        let touchStartDistance = 0;
        let touchStartScale = 1;

        imageContainer.addEventListener('touchstart', (e) => {
            if (e.touches.length === 2) {
                const touch1 = e.touches[0];
                const touch2 = e.touches[1];
                touchStartDistance = Math.hypot(
                    touch2.clientX - touch1.clientX,
                    touch2.clientY - touch1.clientY
                );
                touchStartScale = scale;
                e.preventDefault();
            } else if (e.touches.length === 1 && scale > 1) {
                isDragging = true;
                const touch = e.touches[0];
                startX = touch.clientX;
                startY = touch.clientY;
                startTranslateX = translateX;
                startTranslateY = translateY;
            }
        }, { passive: false });

        imageContainer.addEventListener('touchmove', (e) => {
            if (e.touches.length === 2) {
                const touch1 = e.touches[0];
                const touch2 = e.touches[1];
                const distance = Math.hypot(
                    touch2.clientX - touch1.clientX,
                    touch2.clientY - touch1.clientY
                );
                const newScale = Math.min(Math.max(0.5, touchStartScale * (distance / touchStartDistance)), 5);
                scale = newScale;
                updateTransform();
                e.preventDefault();
            } else if (e.touches.length === 1 && isDragging) {
                const touch = e.touches[0];
                translateX = startTranslateX + (touch.clientX - startX);
                translateY = startTranslateY + (touch.clientY - startY);
                updateTransform();
                e.preventDefault();
            }
        }, { passive: false });

        imageContainer.addEventListener('touchend', () => {
            isDragging = false;
        });

        const topCloseBtn = document.createElement('button');
        topCloseBtn.textContent = '✕';
        topCloseBtn.style.cssText = `
            position: absolute;
            top: 20px;
            right: 20px;
            width: 50px;
            height: 50px;
            background: rgba(244, 67, 54, 0.9);
            color: white;
            border: 2px solid white;
            border-radius: 50%;
            cursor: pointer;
            font-size: 24px;
            font-weight: bold;
            z-index: 30001;
            display: flex;
            align-items: center;
            justify-content: center;
            box-shadow: 0 4px 8px rgba(0, 0, 0, 0.3);
            transition: transform 0.2s, background 0.2s;
        `;
        topCloseBtn.onmouseover = () => {
            topCloseBtn.style.transform = 'scale(1.1)';
            topCloseBtn.style.background = 'rgba(244, 67, 54, 1)';
        };
        topCloseBtn.onmouseout = () => {
            topCloseBtn.style.transform = 'scale(1)';
            topCloseBtn.style.background = 'rgba(244, 67, 54, 0.9)';
        };
        topCloseBtn.onclick = (e) => {
            e.stopPropagation();
            overlay.remove();
        };

        imageContainer.appendChild(img);
        overlay.appendChild(imageContainer);
        overlay.appendChild(topCloseBtn);

        document.body.appendChild(overlay);
    }

    // Delete handout (keeper only)
    async function deleteHandout(handoutId) {
        if (!confirm('Delete this handout? This cannot be undone.')) return;

        const handouts = loadHandouts(KEEPER_HANDOUTS_KEY, 'keeper');
        const target = handouts.find(h => h.id === handoutId) || null;

        if (target && isServerStoredHandout(target)) {
            const dirPath = getHandoutServerDir(target);
            if (dirPath && window.serverFiles && typeof window.serverFiles.listDir === 'function' && typeof window.serverFiles.deleteFile === 'function') {
                try {
                    const entries = await window.serverFiles.listDir(dirPath, true);
                    if (Array.isArray(entries)) {
                        for (let i = 0; i < entries.length; i++) {
                            const name = (entries[i] && entries[i].name ? entries[i].name : '').toString();
                            if (!name) continue;
                            await window.serverFiles.deleteFile(`${dirPath}/${name}`);
                        }
                    }
                } catch (e) {
                    // Best effort cleanup.
                }
            }

            if (dirPath && window.serverFiles && typeof window.serverFiles.removeDir === 'function') {
                try {
                    await window.serverFiles.removeDir(dirPath);
                } catch (e) {
                    // Folder remove is best effort.
                }
            }
        }

        const filtered = handouts.filter(h => h.id !== handoutId);
        saveHandouts(KEEPER_HANDOUTS_KEY, filtered);
        broadcastKeeperHandoutsChannel();
        clearHandoutImageKeys(handoutId);

        refreshKeeperHandoutsList();
        refreshScopeOptionLists();

        if (window.showExperienceNotification) {
            window.showExperienceNotification('Handout deleted', '#FF9800', 'white', 3000);
        }
    }

    // Download/export a received handout
    async function downloadPlayerHandout(handout) {
        try {
            const mimeType = handout.mimeType || guessMimeFromFilename(handout.filename || handout.name);
            const extension = extensionFromMimeOrFilename(mimeType, handout.filename || handout.name);
            const safeName = sanitizePathSegment((handout.name || handout.filename || 'handout').replace(/\.[^/.]+$/g, ''), 80);
            const filename = `${safeName}.${extension}`;

            const dest = await askDest();
            if (!dest) return;

            let base64Content = '';
            const storageMode = normalizeHandoutStorageMode(handout.storageMode, handout.serverPath ? 'server-link' : 'legacy-inline');
            if (storageMode === 'server-link') {
                const remoteUrl = resolveHandoutAssetUrl(handout, Date.now());
                if (!remoteUrl) {
                    throw new Error('Missing handout link URL');
                }
                const response = await fetch(remoteUrl, { method: 'GET', mode: 'cors', credentials: 'include', cache: 'no-store' });
                if (!response.ok) {
                    throw new Error('Failed to fetch linked handout');
                }
                const buffer = await response.arrayBuffer();
                const bytes = new Uint8Array(buffer);
                const chunkSize = 8192;
                const parts = [];
                for (let i = 0; i < bytes.length; i += chunkSize) {
                    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
                    parts.push(String.fromCharCode.apply(null, chunk));
                }
                base64Content = btoa(parts.join(''));
            } else if (storageMode === 'server-chunked-link') {
                const chunkedDataUrl = await resolveHandoutMediaUrlAsync(handout, Date.now());
                if (!chunkedDataUrl || !chunkedDataUrl.startsWith('data:')) {
                    throw new Error('Failed to load chunked handout');
                }
                base64Content = dataUrlToBase64(chunkedDataUrl);
            } else {
                const inlineDataUrl = getInlineHandoutDataUrl(handout);
                if (inlineDataUrl && inlineDataUrl.startsWith('data:')) {
                    base64Content = (inlineDataUrl.split(',')[1] || '').trim();
                }
            }

            if (!base64Content) {
                throw new Error('Handout data unavailable for export');
            }

            if (dest === 'server' && typeof window.showServerSaveDialog === 'function') {
                const result = await window.showServerSaveDialog(filename, base64Content, { rawBase64: true, noCompress: true, recentApp: 'handouts' });
                if (result.saved && window.showExperienceNotification) {
                    window.showExperienceNotification('Handout saved to server', '#4CAF50', 'white', 3000);
                }
            } else if (dest === 'vfs' && typeof window.showVfsSaveDialog === 'function') {
                // Decode base64 to binary for VFS storage
                const binaryStr = atob(base64Content);
                const bytes = new Uint8Array(binaryStr.length);
                for (let i = 0; i < binaryStr.length; i++) bytes[i] = binaryStr.charCodeAt(i);
                const vfsResult = await window.showVfsSaveDialog(filename, bytes.buffer, { recentApp: 'handouts', mimeType: mimeType });
                if (vfsResult.saved && window.showExperienceNotification) {
                    window.showExperienceNotification('Handout saved to local FS', '#4CAF50', 'white', 3000);
                }
            } else {
                // Decode base64 to blob for save-as dialog
                const binaryStr = atob(base64Content);
                const bytes = new Uint8Array(binaryStr.length);
                for (let i = 0; i < binaryStr.length; i++) bytes[i] = binaryStr.charCodeAt(i);
                const blob = new Blob([bytes], { type: mimeType });
                await window.saveFileLocally(filename, blob);
                if (window.showExperienceNotification) {
                    window.showExperienceNotification('Handout saved', '#4CAF50', 'white', 3000);
                }
            }
        } catch (error) {
            if (window.showExperienceNotification) {
                window.showExperienceNotification('Failed to save handout', '#f44336', 'white', 3000);
            }
        }
    }

    // Delete a received handout
    function deletePlayerHandout(handoutId) {
        if (!confirm('Delete this received handout? This cannot be undone.')) return;

        const handouts = loadHandouts(PLAYER_HANDOUTS_KEY, 'player');
        const filtered = handouts.filter(h => h.id !== handoutId);
        saveHandouts(PLAYER_HANDOUTS_KEY, filtered);
        clearHandoutImageKeys(handoutId);

        refreshPlayerHandoutsList();
        refreshScopeOptionLists();

        if (window.showExperienceNotification) {
            window.showExperienceNotification('Handout deleted', '#FF9800', 'white', 3000);
        }
    }

    // Close handout modal
    function closeHandoutModal() {
        if (batch && sending) return;
        batch = null;
        byId('handoutBatchFiles').replaceChildren();
        clearTimeout(rosterTimer);
        rosterVersion++;
        rosterContext = null;
        const modal = document.getElementById('handoutDistributionModal');
        if (modal) modal.style.display = 'none';
        currentHandoutForDistribution = null;
    }

    function togglePlayerHandoutsPanel() {
        const panel = document.getElementById('playerHandoutsPanel');
        if (!panel) return;

        if (typeof window.smartTogglePanel === 'function') {
            window.smartTogglePanel(panel,
                // onOpen callback
                () => {
                    refreshPlayerHandoutsList();
                    setTimeout(() => {
                        if (window.ensurePanelVisible) window.ensurePanelVisible(panel);
                    }, 10);
                },
                // onClose callback (no special cleanup needed)
                null
            );
        } else {
            // Fallback to simple toggle
            const isVisible = panel.style.display === 'block';
            if (isVisible) {
                panel.style.display = 'none';
            } else {
                panel.style.display = 'block';
                refreshPlayerHandoutsList();
                if (window.bringToFront) window.bringToFront(panel);
            }
            if (window.saveWindowState) window.saveWindowState('playerHandoutsPanel');
        }
    }

    // Export to window namespace
    window.uploadHandouts = uploadHandouts;
    window.uploadPlayerHandouts = uploadPlayerHandouts;
    window.compressImage = compressImage;
    window.handleHandoutFileSelection = handleHandoutFileSelection;
    window.uploadKeeperHandoutFiles = uploadKeeperHandoutFiles;
    window.handlePlayerHandoutFileSelection = handlePlayerHandoutFileSelection;
    window.refreshKeeperHandoutsList = refreshKeeperHandoutsList;
    window.showHandoutDistributionModal = showHandoutDistributionModal;
    window.refreshHandoutPlayerList = refreshHandoutPlayerList;
    window.addManualRecipient = addManualRecipient;
    window.confirmHandoutDistribution = confirmHandoutDistribution;
    window.sendHandoutToPlayer = sendHandoutToPlayer;
    window.handleIncomingHandoutChunk = handleIncomingHandoutChunk;
    window.handleIncomingHandout = handleIncomingHandout;
    window.refreshPlayerHandoutsList = refreshPlayerHandoutsList;
    window.viewHandoutFullscreen = viewHandoutFullscreen;
    window.deleteHandout = deleteHandout;
    window.downloadPlayerHandout = downloadPlayerHandout;
    window.deletePlayerHandout = deletePlayerHandout;
    window.closeHandoutModal = closeHandoutModal;
    window.togglePlayerHandoutsPanel = togglePlayerHandoutsPanel;
    window.showHandoutUrlDebugDialog = showHandoutUrlDebugDialog;
    window.getHandoutUrlDebugSnapshot = function() {
        return window.cocHandoutUrlDebug || null;
    };

    // Export constants
    window.KEEPER_HANDOUTS_KEY = KEEPER_HANDOUTS_KEY;
    window.PLAYER_HANDOUTS_KEY = PLAYER_HANDOUTS_KEY;

    // Internal test helpers — used by test-handout-storage.js only
    window._handoutStorage = {
        load: loadHandouts,
        save: saveHandouts,
        getImg: getHandoutImageData,
        setImg: setHandoutImageData,
        getData: getHandoutInlineData,
        setData: setHandoutInlineData,
        clearKeys: clearHandoutImageKeys,
        IMG_PREFIX: HANDOUT_IMG_PREFIX,
        DATA_PREFIX: HANDOUT_DATA_PREFIX,
        MIGRATION_FLAG: HANDOUT_IMG_MIGRATION_FLAG,
        KEEPER_KEY: KEEPER_HANDOUTS_KEY,
        PLAYER_KEY: PLAYER_HANDOUTS_KEY,
        isPlaceholder: isGeneratedPlaceholderDataUrl
    };

    // Initialize event listeners when DOM is ready
    function initHandoutEventListeners() {
        byId('handoutSearch').oninput = renderRoster;
        byId('handoutOnline').onclick = () => {
            chosen.clear();
            for (const row of rosterRows) {
                if (row.online && !changed.has(row.login)) chosen.set(row.login, identity(row));
            }
            renderRoster();
        };
        byId('handoutClear').onclick = () => {
            chosen.clear();
            renderRoster();
        };
        // Refresh button
        const refreshBtn = document.getElementById('refreshHandoutPlayers');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', refreshHandoutPlayerList);
        }

        // Manual recipient add button
        const addBtn = document.getElementById('addManualRecipient');
        if (addBtn) {
            addBtn.addEventListener('click', addManualRecipient);
        }

        // Manual recipient input - allow Enter key to add
        const manualInput = document.getElementById('handoutManualRecipient');
        if (manualInput) {
            manualInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    addManualRecipient();
                }
            });
        }

        // Keeper campaign scope controls
        const keeperScopeApplyBtn = document.getElementById('keeperHandoutScopeApplyBtn');
        if (keeperScopeApplyBtn) {
            keeperScopeApplyBtn.addEventListener('click', applyKeeperScopeFromInputs);
        }
        const keeperScopeClearBtn = document.getElementById('keeperHandoutScopeClearBtn');
        if (keeperScopeClearBtn) {
            keeperScopeClearBtn.addEventListener('click', clearKeeperScopeSelection);
        }

        const keeperScopeInputIds = [
            'keeperHandoutCampaignInput',
            'keeperHandoutAdventureInput',
            'keeperHandoutChapterInput'
        ];
        keeperScopeInputIds.forEach((id) => {
            const input = document.getElementById(id);
            if (!input) return;
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    applyKeeperScopeFromInputs();
                }
            });
            input.addEventListener('change', applyKeeperScopeFromInputs);
        });

        // Player filter controls
        const playerFilterApplyBtn = document.getElementById('playerHandoutFilterApplyBtn');
        if (playerFilterApplyBtn) {
            playerFilterApplyBtn.addEventListener('click', applyPlayerFilterFromInputs);
        }
        const playerFilterClearBtn = document.getElementById('playerHandoutFilterClearBtn');
        if (playerFilterClearBtn) {
            playerFilterClearBtn.addEventListener('click', clearPlayerFilterSelection);
        }

        const playerFilterInputIds = [
            'playerHandoutCampaignFilter',
            'playerHandoutAdventureFilter',
            'playerHandoutChapterFilter'
        ];
        playerFilterInputIds.forEach((id) => {
            const input = document.getElementById(id);
            if (!input) return;
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    applyPlayerFilterFromInputs();
                }
            });
            input.addEventListener('change', applyPlayerFilterFromInputs);
        });

        // Load handouts from localStorage on init
        // This ensures previously received handouts are displayed after page reload
        setKeeperScopeInputs(loadKeeperScope());
        setPlayerFilterInputs(loadPlayerFilter());
        refreshHandoutHeaderBadges();
        refreshScopeOptionLists();
        refreshPlayerHandoutsList();
        refreshKeeperHandoutsList();

        // Add click listener on player handouts panel header to refresh when brought to front
        // This prevents handouts from "disappearing" during runtime
        // Note: Only refresh on header click, not on content clicks (to not interfere with image click handlers)
        const playerHandoutsPanel = document.getElementById('playerHandoutsPanel');
        if (playerHandoutsPanel) {
            const header = playerHandoutsPanel.querySelector('.keeper-panel-header');
            if (header) {
                header.addEventListener('click', (e) => {
                    // Only refresh if the click target is within the header itself, not bubbling from content
                    // This prevents interference with handout image clicks
                    if (e.target.closest('.keeper-panel-header')) {
                        refreshPlayerHandoutsList();
                    }
                });
            }

            // Track previous display state to only refresh on actual visibility changes
            let playerPanelWasHidden = playerHandoutsPanel.style.display === 'none';

            // Also refresh when the panel becomes visible (from hidden to shown)
            const playerObserver = new MutationObserver((mutations) => {
                mutations.forEach((mutation) => {
                    if (mutation.type === 'attributes' && mutation.attributeName === 'style') {
                        const isNowHidden = playerHandoutsPanel.style.display === 'none';
                        // Only refresh when transitioning from hidden to visible
                        if (playerPanelWasHidden && !isNowHidden) {
                            refreshPlayerHandoutsList();
                        }
                        playerPanelWasHidden = isNowHidden;
                    }
                });
            });
            playerObserver.observe(playerHandoutsPanel, { attributes: true, attributeFilter: ['style'] });
        }

    }

    // Initialize when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initHandoutEventListeners);
    } else {
        initHandoutEventListeners();
    }

    // ── One-time startup migration ─────────────────────────────────────────
    // Move any imageData / inlineData still embedded in the handout list JSON
    // into per-handout appStorage keys, keeping the list slim.
    // Deferred via setTimeout so appStorage is guaranteed to be initialised.
    (function _migrateEmbeddedHandoutImages() {
        setTimeout(function() {
        if (typeof appStorage === 'undefined') return;
        if (appStorage.getItem(HANDOUT_IMG_MIGRATION_FLAG)) return;
        try {
            var migrateKey = function(storageKey) {
                var raw = appStorage.getItem(storageKey);
                if (!raw) return false;
                var parsed;
                try { parsed = JSON.parse(raw); } catch (e) { return false; }
                if (!Array.isArray(parsed)) return false;
                var changed = false;
                var slim = parsed.map(function(item) {
                    var id = item && item.id;
                    if (!id) return item;
                    var copy = Object.assign({}, item);

                    var img = (copy.imageData || '').toString();
                    if (img && img.startsWith('data:') && !isGeneratedPlaceholderDataUrl(img)) {
                        if (!appStorage.getItem(HANDOUT_IMG_PREFIX + id)) {
                            appStorage.setItem(HANDOUT_IMG_PREFIX + id, img);
                        }
                        copy.imageData = '';
                        changed = true;
                    }

                    var dat = (copy.inlineData || '').toString();
                    if (dat && dat.startsWith('data:')) {
                        if (!appStorage.getItem(HANDOUT_DATA_PREFIX + id)) {
                            appStorage.setItem(HANDOUT_DATA_PREFIX + id, dat);
                        }
                        copy.inlineData = '';
                        changed = true;
                    }

                    return copy;
                });
                if (changed) {
                    appStorage.setItem(storageKey, JSON.stringify(slim));
                }
                return changed;
            };
            migrateKey(KEEPER_HANDOUTS_KEY);
            migrateKey(PLAYER_HANDOUTS_KEY);
            appStorage.setItem(HANDOUT_IMG_MIGRATION_FLAG, '1');
        } catch (e) { }
        }, 0);
    }());

})();
