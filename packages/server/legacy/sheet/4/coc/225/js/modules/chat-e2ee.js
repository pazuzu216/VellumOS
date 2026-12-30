(function () {
    'use strict';

    var STORAGE_ENABLED_KEY = 'coc_chat_e2ee_enabled';
    var STORAGE_KEY_MODE = 'coc_chat_e2ee_key_mode';
    var STORAGE_KEY_PKI_RECORD = 'coc_chat_e2ee_pki_v1';
    var STORAGE_KEY_PUBLIC_DIR = 'coc_chat_e2ee_pub_dir_v1';
    var STORAGE_KEY_TRUST_DIR = 'coc_chat_e2ee_trust_v1';

    var KDF_SALT_MANUAL = 'VellumOS.Chat.E2EE.v1';
    var KDF_SALT_PKI_STORAGE = 'VellumOS.Chat.E2EE.PKI.Storage.v1';
    var ENVELOPE_V1_PREFIX = 'E2EE1:';
    var ENVELOPE_V2_PREFIX = 'E2EE2:';
    var CONTROL_PUBKEY_PREFIX = 'E2EE_KEYV1:';
    var CONTROL_KEYREQ_PREFIX = 'E2EE_KEYREQV1:';
    var SIGNED_PREKEY_CONTEXT = 'VellumOS.Chat.E2EE.SignedPrekey.v1';
    var SIGNED_PREKEY_ALG = 'ECDSA-P256-SHA256';
    var VERIFY_STATUS_TOFU = 'tofu';
    var VERIFY_STATUS_VERIFIED = 'verified';
    var VERIFY_STATUS_CHANGED = 'changed';
    var MAX_LEGACY_PREKEYS = 6;
    var KEY_MODE_MANUAL = 'manual';
    var KEY_MODE_LOGIN = 'login';

    var _enabled = false;
    var _keyMode = KEY_MODE_LOGIN;
    var _manualKey = null;
    var _hasManualKey = false;
    var _keyOrigin = '';
    var _lastLoginSeed = '';
    var _loginLoadPromise = null;
    var _loginLoadSeed = '';
    var _decryptCache = new Map();

    var _pkiReady = false;
    var _pkiKeyId = '';
    var _pkiPublicJwk = null;
    var _pkiPublicKey = null;
    var _pkiPrivateKey = null;
    var _identityKeyId = '';
    var _identityPublicJwk = null;
    var _identityPublicKey = null;
    var _identityPrivateKey = null;
    var _signedPrekeySignature = '';
    var _pkiCreatedAt = 0;
    var _pkiLegacyByKid = {};
    var _publicDirectoryByKid = {};
    var _aliasToKid = {};
    var _publicKeyCache = new Map();
    var _lastAnnounceAt = 0;
    var _aliasTrustByAlias = {};
    var _trustWarnings = [];
    const pqWorkerUrl = window.VELLUM_BUILD && window.VELLUM_BUILD.assetUrl
        ? window.VELLUM_BUILD.assetUrl('js/modules/chat-pq-worker.js')
        : typeof document !== 'undefined' && document.currentScript && document.currentScript.src
            ? new URL('chat-pq-worker.js', document.currentScript.src).href : '';
    let pqWorker, pqSelf, pqSerial = 0, pqGeneration = 0;
    const pqPending = new Map();
    const pqRequired = () => appStorage.getItem('coc_chat_pq_required') === '1';
    function resetPqWorker(reason) {
        pqGeneration++;
        pqSelf = null;
        if (pqWorker) pqWorker.terminate();
        pqWorker = null;
        pqPending.forEach(task => task.reject(Error(reason)));
        pqPending.clear();
    }
    function pqCall(input) {
        if (!pqWorker) {
            const worker = new Worker(pqWorkerUrl);
            pqWorker = worker;
            pqWorker.onmessage = ({data}) => {
                const task = pqPending.get(data.id);
                pqPending.delete(data.id);
                if (task) data.error ? task.reject(Error(data.error)) : task.resolve(data.result);
            };
            pqWorker.onerror = () => {
                if (worker === pqWorker) resetPqWorker('PQ worker unavailable');
            };
        }
        return new Promise((resolve,reject) => {
            const id = ++pqSerial;
            pqPending.set(id,{resolve,reject});
            pqWorker.postMessage({...input,id});
        });
    }
    function pqPublic(kid) {
        return JSON.parse(appStorage.getItem('pq.pub.' + kid) || 'null');
    }
    async function pqSeed(kid, loginSeed, create) {
        const name = 'pq.key.' + kid;
        const stored = appStorage.getItem(name);
        if (stored) return base64UrlDecode(await decryptStringFromStorage(JSON.parse(stored), loginSeed));
        if (!create || pqPublic(kid)) throw Error('Missing PQ private key');
        const bytes = window.crypto.getRandomValues(new Uint8Array(64));
        appStorage.setItem(name, JSON.stringify(await encryptStringForStorage(base64UrlEncode(bytes), loginSeed)));
        return bytes;
    }
    const pqBinding = keys => new TextEncoder().encode('VellumOS.PQ.Binding.v3:' + JSON.stringify(keys));
    async function pqInit(loginSeed) {
        resetPqWorker('PQ key changed');
        if (!pqRequired() && !pqPublic(_pkiKeyId)) return;
        const generation = pqGeneration;
        const kid = _pkiKeyId;
        const seed = await pqSeed(kid,loginSeed,true);
        if (generation !== pqGeneration || _pkiKeyId !== kid) throw Error('Login changed');
        const pending = pqCall({op:'init',seed,kid,identity:_identityKeyId});
        seed.fill(0);
        const keys = await pending;
        const sig = await window.crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},_identityPrivateKey,pqBinding(keys));
        if (generation !== pqGeneration || _pkiKeyId !== kid) throw Error('Login changed');
        appStorage.setItem('pq.pub.' + kid,JSON.stringify(keys));
        pqSelf = {keys,binding:base64UrlEncode(new Uint8Array(sig))};
    }
    async function pqAccept(bundle) {
        const {keys,binding} = bundle.pq;
        if (keys.kid !== bundle.kid || keys.identity !== bundle.idKid ||
            await computeKeyIdFromPublicJwk(bundle.pub) !== bundle.kid) return false;
        const pinned = pqPublic(keys.kid);
        if (pinned && (pinned.signingKey !== keys.signingKey || pinned.kemKey !== keys.kemKey)) return false;
        const identity = await importIdentityPublicKeyFromJwk(bundle.idPub);
        if (!await window.crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},identity,base64UrlDecode(binding),pqBinding(keys))) return false;
        await pqCall({op:'check',keys});
        appStorage.setItem('pq.pub.' + keys.kid,JSON.stringify(keys));
        return true;
    }

    function toSeedFingerprint(seed) {
        var text = String(seed || '');
        var hash = 2166136261;
        for (var i = 0; i < text.length; i++) {
            hash ^= text.charCodeAt(i);
            hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
        }
        hash = hash >>> 0;
        return hash.toString(16).padStart(8, '0') + ':' + text.length;
    }

    function getVerificationCode(value) {
        var raw = toSeedFingerprint('verify:' + String(value || ''));
        var clean = raw.replace(/[^0-9a-f]/gi, '').toUpperCase();
        if (clean.length < 12) {
            clean = (clean + '000000000000').slice(0, 12);
        }
        return clean.slice(0, 4) + '-' + clean.slice(4, 8) + '-' + clean.slice(8, 12);
    }

    function stableStringify(value) {
        if (Array.isArray(value)) {
            return '[' + value.map(function (item) { return stableStringify(item); }).join(',') + ']';
        }
        if (value && typeof value === 'object') {
            return '{' + Object.keys(value).sort().map(function (key) {
                return JSON.stringify(key) + ':' + stableStringify(value[key]);
            }).join(',') + '}';
        }
        return JSON.stringify(value);
    }

    function getPublicFingerprint(publicJwk) {
        return toSeedFingerprint('jwk:' + stableStringify(publicJwk || {}));
    }

    function getUnackedTrustWarnings() {
        return (_trustWarnings || []).filter(function (warning) {
            return warning && !warning.acked;
        });
    }

    function hasCryptoSupport() {
        return !!(window.crypto && window.crypto.subtle);
    }

    function loadEnabledState() {
        try {
            var stored = appStorage.getItem(STORAGE_ENABLED_KEY);
            if (stored === null || typeof stored === 'undefined' || stored === '') {
                _enabled = true;
                saveEnabledState();
                return;
            }
            _enabled = stored === '1';
        } catch (e) {
            _enabled = true;
        }
    }

    function saveEnabledState() {
        try {
            appStorage.setItem(STORAGE_ENABLED_KEY, _enabled ? '1' : '0');
        } catch (e) {
            // ignore storage errors
        }
    }

    function loadKeyModeState() {
        try {
            var raw = appStorage.getItem(STORAGE_KEY_MODE);
            var saved = (raw || '').toString().trim().toLowerCase();
            if (!saved) {
                _keyMode = KEY_MODE_LOGIN;
                saveKeyModeState();
                return;
            }
            _keyMode = (saved === KEY_MODE_LOGIN) ? KEY_MODE_LOGIN : KEY_MODE_MANUAL;
        } catch (e) {
            _keyMode = KEY_MODE_LOGIN;
        }
    }

    function saveKeyModeState() {
        try {
            appStorage.setItem(STORAGE_KEY_MODE, _keyMode);
        } catch (e) {
            // ignore storage errors
        }
    }

    function base64UrlEncode(bytes) {
        var bin = '';
        for (var i = 0; i < bytes.length; i++) {
            bin += String.fromCharCode(bytes[i]);
        }
        return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    }

    function base64UrlDecode(str) {
        var normalized = (str || '').replace(/-/g, '+').replace(/_/g, '/');
        while (normalized.length % 4) normalized += '=';
        var bin = atob(normalized);
        var out = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) {
            out[i] = bin.charCodeAt(i);
        }
        return out;
    }

    function encodeJsonPayload(obj) {
        var text = JSON.stringify(obj || {});
        return base64UrlEncode(new TextEncoder().encode(text));
    }

    function decodeJsonPayload(encoded) {
        var bytes = base64UrlDecode(encoded || '');
        var text = new TextDecoder().decode(bytes);
        return JSON.parse(text);
    }

    function normalizeEnvelopeSource(message, prefix) {
        if (typeof message !== 'string') return '';
        var source = String(message || '').trim();
        if (!source) return '';
        if (source.startsWith(prefix)) return source;
        // Legacy/history compatibility: some records may contain routing
        // metadata before the encrypted payload (e.g. "from,to,E2EE2:...").
        var marker = ',' + prefix;
        var markerIdx = source.indexOf(marker);
        if (markerIdx >= 0) {
            return source.substring(markerIdx + 1).trim();
        }
        return source;
    }

    function parseEnvelopeV1(message) {
        var source = normalizeEnvelopeSource(message, ENVELOPE_V1_PREFIX);
        if (!source || !source.startsWith(ENVELOPE_V1_PREFIX)) {
            return null;
        }
        var payload = source.substring(ENVELOPE_V1_PREFIX.length);
        var parts = payload.split('.');
        if (parts.length !== 2) return null;
        return {
            iv: parts[0],
            ct: parts[1]
        };
    }

    function parseEnvelopeV2(message) {
        var source = normalizeEnvelopeSource(message, ENVELOPE_V2_PREFIX);
        if (!source || !source.startsWith(ENVELOPE_V2_PREFIX)) {
            return null;
        }
        var payload = source.substring(ENVELOPE_V2_PREFIX.length);
        if (!payload) return null;
        try {
            var parsed = decodeJsonPayload(payload);
            if (!parsed || parsed.v !== 2 || !parsed.iv || !parsed.ct || !Array.isArray(parsed.keys)) {
                return null;
            }
            return parsed;
        } catch (e) {
            return null;
        }
    }

    function normalizeAlias(value) {
        return (value || '').toString().trim().toUpperCase();
    }

    function isKeeperIdentity(value) {
        var n = normalizeAlias(value);
        return n === 'SL' || n === 'KEEPER';
    }

    function getSenderSessionName() {
        var port = window.location && String(window.location.port || '');
        var onKeeperPort = typeof window.isTsimGmPort === 'function' ? window.isTsimGmPort(port)
            : port === '8082' || port === '18082';
        if (onKeeperPort) return 'SL';

        if (window.loginManager && typeof window.loginManager.getUsername === 'function') {
            var login = window.loginManager.getUsername();
            if (login) return login;
        }

        var committed = '';
        try {
            committed = window.networkManager &&
                window.networkManager.callbacks &&
                window.networkManager.callbacks.getCommittedPlayerName
                ? window.networkManager.callbacks.getCommittedPlayerName()
                : '';
        } catch (e) {
            committed = '';
        }

        return committed || (window.getPlayerName ? window.getPlayerName() : 'Player') || 'Player';
    }

    function getSelfAliases() {
        var aliases = new Set();
        var primary = getSenderSessionName();
        if (primary) aliases.add(normalizeAlias(primary));

        try {
            var storedLogin = (appStorage.getItem('coc_login_username') || '').toString().trim();
            if (storedLogin) aliases.add(normalizeAlias(storedLogin));
        } catch (e) {
            // ignore
        }

        if (window.loginManager && typeof window.loginManager.getUsername === 'function') {
            try {
                var loginName = (window.loginManager.getUsername() || '').toString().trim();
                if (loginName) aliases.add(normalizeAlias(loginName));
            } catch (e) {
                // ignore
            }
        }

        if (isKeeperIdentity(primary)) {
            aliases.add('SL');
            aliases.add('KEEPER');
        }

        return Array.from(aliases).filter(Boolean);
    }

    function getLoginSeed() {
        if (!window.loginManager || typeof window.loginManager.getChatE2eeSeed !== 'function') {
            return null;
        }
        try {
            var seedInfo = window.loginManager.getChatE2eeSeed();
            if (!seedInfo || !seedInfo.seed) return null;
            return seedInfo;
        } catch (e) {
            return null;
        }
    }

    async function deriveManualKey(passphrase) {
        if (!hasCryptoSupport()) {
            throw new Error('WebCrypto is not available in this browser.');
        }
        var enc = new TextEncoder();
        var keyMaterial = await window.crypto.subtle.importKey(
            'raw',
            enc.encode(passphrase),
            { name: 'PBKDF2' },
            false,
            ['deriveKey']
        );
        return window.crypto.subtle.deriveKey(
            {
                name: 'PBKDF2',
                salt: enc.encode(KDF_SALT_MANUAL),
                iterations: 250000,
                hash: 'SHA-256'
            },
            keyMaterial,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
    }

    async function deriveStorageKey(seed) {
        var enc = new TextEncoder();
        var keyMaterial = await window.crypto.subtle.importKey(
            'raw',
            enc.encode(seed),
            { name: 'PBKDF2' },
            false,
            ['deriveKey']
        );
        return window.crypto.subtle.deriveKey(
            {
                name: 'PBKDF2',
                salt: enc.encode(KDF_SALT_PKI_STORAGE),
                iterations: 180000,
                hash: 'SHA-256'
            },
            keyMaterial,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
    }

    async function encryptStringForStorage(plainText, seed) {
        var key = await deriveStorageKey(seed);
        var iv = new Uint8Array(12);
        window.crypto.getRandomValues(iv);
        var cipherBuf = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: iv },
            key,
            new TextEncoder().encode(plainText)
        );
        return {
            iv: base64UrlEncode(iv),
            ct: base64UrlEncode(new Uint8Array(cipherBuf))
        };
    }

    async function decryptStringFromStorage(payload, seed) {
        if (!payload || !payload.iv || !payload.ct) throw new Error('Invalid encrypted payload.');
        var key = await deriveStorageKey(seed);
        var iv = base64UrlDecode(payload.iv);
        var ct = base64UrlDecode(payload.ct);
        var plainBuf = await window.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: iv },
            key,
            ct
        );
        return new TextDecoder().decode(plainBuf);
    }

    async function computeKeyIdFromPublicJwk(publicJwk) {
        var canonical;
        if ((publicJwk.kty || '').toUpperCase() === 'RSA') {
            canonical = JSON.stringify({
                kty: publicJwk.kty || 'RSA',
                n: publicJwk.n || '',
                e: publicJwk.e || '',
                alg: publicJwk.alg || 'RSA-OAEP-256'
            });
        } else {
            canonical = JSON.stringify({
                kty: publicJwk.kty || '',
                crv: publicJwk.crv || '',
                x: publicJwk.x || '',
                y: publicJwk.y || '',
                alg: publicJwk.alg || ''
            });
        }
        var digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
        return base64UrlEncode(new Uint8Array(digest)).slice(0, 24);
    }

    async function importPublicKeyFromJwk(jwk) {
        return window.crypto.subtle.importKey(
            'jwk',
            jwk,
            { name: 'RSA-OAEP', hash: 'SHA-256' },
            true,
            ['encrypt']
        );
    }

    async function importPrivateKeyFromJwk(jwk) {
        return window.crypto.subtle.importKey(
            'jwk',
            jwk,
            { name: 'RSA-OAEP', hash: 'SHA-256' },
            true,
            ['decrypt']
        );
    }

    async function importIdentityPublicKeyFromJwk(jwk) {
        return window.crypto.subtle.importKey(
            'jwk',
            jwk,
            { name: 'ECDSA', namedCurve: 'P-256' },
            true,
            ['verify']
        );
    }

    async function importIdentityPrivateKeyFromJwk(jwk) {
        return window.crypto.subtle.importKey(
            'jwk',
            jwk,
            { name: 'ECDSA', namedCurve: 'P-256' },
            true,
            ['sign']
        );
    }

    function buildSignedPrekeyMessage(keyId, publicJwk, identityKeyId) {
        return stableStringify({
            ctx: SIGNED_PREKEY_CONTEXT,
            kid: String(keyId || ''),
            idKid: String(identityKeyId || ''),
            pub: publicJwk || {}
        });
    }

    async function signSignedPrekey(identityPrivateKey, keyId, publicJwk, identityKeyId) {
        if (!identityPrivateKey || !keyId || !publicJwk || !identityKeyId) return '';
        var data = new TextEncoder().encode(buildSignedPrekeyMessage(keyId, publicJwk, identityKeyId));
        var signature = await window.crypto.subtle.sign(
            { name: 'ECDSA', hash: 'SHA-256' },
            identityPrivateKey,
            data
        );
        return base64UrlEncode(new Uint8Array(signature));
    }

    async function verifySignedPrekeyPayload(bundle) {
        if (!bundle || !bundle.pub || !bundle.kid) {
            return { ok: false, reason: 'missing-bundle' };
        }
        if (!bundle.idPub || !bundle.idKid || !bundle.spkSig) {
            return { ok: false, reason: 'missing-signature' };
        }
        try {
            var computedIdentityKid = await computeKeyIdFromPublicJwk(bundle.idPub);
            if (String(bundle.idKid || '') !== String(computedIdentityKid || '')) {
                return { ok: false, reason: 'identity-kid-mismatch' };
            }
            var verifyKey = await importIdentityPublicKeyFromJwk(bundle.idPub);
            var data = new TextEncoder().encode(buildSignedPrekeyMessage(bundle.kid, bundle.pub, bundle.idKid));
            var signature = base64UrlDecode(bundle.spkSig);
            var valid = await window.crypto.subtle.verify(
                { name: 'ECDSA', hash: 'SHA-256' },
                verifyKey,
                signature,
                data
            );
            if (!valid) return { ok: false, reason: 'bad-signature' };
            return { ok: true, reason: 'ok', identityKid: computedIdentityKid };
        } catch (e) {
            return { ok: false, reason: 'verify-error:' + String((e && e.message) || e || 'unknown') };
        }
    }

    function rememberLegacyPrekey(kid, publicJwk, privateKey, updatedAt) {
        var normalizedKid = String(kid || '').trim();
        if (!normalizedKid || !publicJwk || !privateKey) return false;
        _pkiLegacyByKid[normalizedKid] = {
            kid: normalizedKid,
            publicJwk: publicJwk,
            privateKey: privateKey,
            updatedAt: Number(updatedAt || Date.now()) || Date.now()
        };
        return true;
    }

    function trimLegacyPrekeys(maxCount) {
        var max = Number(maxCount || MAX_LEGACY_PREKEYS) || MAX_LEGACY_PREKEYS;
        var entries = Object.keys(_pkiLegacyByKid || {}).map(function (kid) {
            var entry = _pkiLegacyByKid[kid];
            if (!entry || !entry.privateKey || !entry.publicJwk) return null;
            return {
                kid: kid,
                updatedAt: Number(entry.updatedAt || 0) || 0
            };
        }).filter(function (entry) {
            return !!entry;
        }).sort(function (a, b) {
            return b.updatedAt - a.updatedAt;
        });
        var keep = new Set(entries.slice(0, max).map(function (entry) {
            return entry.kid;
        }));
        Object.keys(_pkiLegacyByKid || {}).forEach(function (kid) {
            if (!keep.has(kid)) delete _pkiLegacyByKid[kid];
        });
    }

    async function exportLegacyEntriesForPersist(includeActive) {
        var map = new Map();

        if (includeActive && _pkiKeyId && _pkiPublicJwk && _pkiPrivateKey) {
            try {
                var activePrivateJwk = await window.crypto.subtle.exportKey('jwk', _pkiPrivateKey);
                map.set(_pkiKeyId, {
                    kid: _pkiKeyId,
                    pub: _pkiPublicJwk,
                    privJwk: activePrivateJwk,
                    updatedAt: Number(_pkiCreatedAt || Date.now()) || Date.now()
                });
            } catch (e) {
                // ignore active export errors
            }
        }

        var legacyKids = Object.keys(_pkiLegacyByKid || {});
        for (var i = 0; i < legacyKids.length; i++) {
            var kid = legacyKids[i];
            if (!kid || map.has(kid)) continue;
            var legacyEntry = _pkiLegacyByKid[kid];
            if (!legacyEntry || !legacyEntry.privateKey || !legacyEntry.publicJwk) continue;
            try {
                var legacyPrivateJwk = await window.crypto.subtle.exportKey('jwk', legacyEntry.privateKey);
                map.set(kid, {
                    kid: kid,
                    pub: legacyEntry.publicJwk,
                    privJwk: legacyPrivateJwk,
                    updatedAt: Number(legacyEntry.updatedAt || Date.now()) || Date.now()
                });
            } catch (e) {
                // ignore malformed legacy key material
            }
        }

        return Array.from(map.values()).sort(function (a, b) {
            return (Number(b.updatedAt || 0) || 0) - (Number(a.updatedAt || 0) || 0);
        }).slice(0, MAX_LEGACY_PREKEYS);
    }

    function rebuildAliasIndex() {
        _aliasToKid = {};
        Object.keys(_publicDirectoryByKid || {}).forEach(function (kid) {
            var entry = _publicDirectoryByKid[kid];
            if (!entry || !Array.isArray(entry.aliases)) return;
            entry.aliases.forEach(function (alias) {
                var n = normalizeAlias(alias);
                if (!n) return;
                var prevKid = _aliasToKid[n];
                if (!prevKid) {
                    _aliasToKid[n] = kid;
                    return;
                }
                var prevEntry = _publicDirectoryByKid[prevKid];
                var prevUpdated = prevEntry && prevEntry.updatedAt ? Number(prevEntry.updatedAt) : 0;
                var nextUpdated = entry.updatedAt ? Number(entry.updatedAt) : 0;
                if (nextUpdated >= prevUpdated) {
                    _aliasToKid[n] = kid;
                }
            });
        });
    }

    function normalizeTrustState() {
        Object.keys(_publicDirectoryByKid || {}).forEach(function (kid) {
            var entry = _publicDirectoryByKid[kid];
            if (!entry || typeof entry !== 'object') return;
            if (!Array.isArray(entry.aliases)) entry.aliases = [];
            if (!entry.fingerprint && entry.pub) {
                entry.fingerprint = getPublicFingerprint(entry.pub);
            }
            if (!entry.idKid) entry.idKid = '';
            if (!entry.idPub) entry.idPub = null;
            if (!entry.idFingerprint && entry.idPub) {
                entry.idFingerprint = getPublicFingerprint(entry.idPub);
            }
            if (!entry.spkSig) entry.spkSig = '';
            if (!entry.sigAlg) entry.sigAlg = '';
            if (!entry.sigStatus) entry.sigStatus = '';
            if (!entry.firstSeenAt) {
                entry.firstSeenAt = entry.updatedAt || Date.now();
            }
        });

        Object.keys(_aliasTrustByAlias || {}).forEach(function (alias) {
            var trust = _aliasTrustByAlias[alias];
            if (!trust || typeof trust !== 'object') {
                delete _aliasTrustByAlias[alias];
                return;
            }
            if (!trust.currentFingerprint && trust.currentKid && _publicDirectoryByKid[trust.currentKid]) {
                trust.currentFingerprint = _publicDirectoryByKid[trust.currentKid].fingerprint || '';
            }
            if (!trust.trustedFingerprint) {
                trust.trustedFingerprint = trust.currentFingerprint || '';
            }
            if (!trust.trustedKid) {
                trust.trustedKid = trust.currentKid || '';
            }
            if (typeof trust.warningCount !== 'number') {
                trust.warningCount = 0;
            }
            if (!trust.verificationStatus) {
                trust.verificationStatus = VERIFY_STATUS_TOFU;
            }
            if (typeof trust.tofuAt !== 'number') {
                trust.tofuAt = Number(trust.firstSeenAt || Date.now()) || Date.now();
            }
            if (typeof trust.verifiedAt !== 'number') {
                trust.verifiedAt = 0;
            }
            if (!trust.verifiedFingerprint) {
                trust.verifiedFingerprint = '';
            }
            if (!trust.verificationMethod) {
                trust.verificationMethod = '';
            }
            if (trust.verificationStatus === VERIFY_STATUS_VERIFIED && !trust.verifiedFingerprint) {
                trust.verifiedFingerprint = trust.trustedFingerprint || '';
            }
        });

        _trustWarnings = (_trustWarnings || []).filter(function (warning) {
            return warning && warning.id;
        });
    }

    function loadPublicDirectoryState() {
        _publicDirectoryByKid = {};
        _aliasToKid = {};
        _publicKeyCache.clear();
        try {
            var raw = appStorage.getItem(STORAGE_KEY_PUBLIC_DIR);
            if (!raw) return;
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || !parsed.byKid || typeof parsed.byKid !== 'object') {
                return;
            }
            _publicDirectoryByKid = parsed.byKid;
            normalizeTrustState();
            rebuildAliasIndex();
        } catch (e) {
            _publicDirectoryByKid = {};
            _aliasToKid = {};
        }
    }

    function persistPublicDirectoryState() {
        try {
            appStorage.setItem(STORAGE_KEY_PUBLIC_DIR, JSON.stringify({
                v: 1,
                byKid: _publicDirectoryByKid
            }));
        } catch (e) {
            // ignore storage errors
        }
    }

    function loadTrustState() {
        _aliasTrustByAlias = {};
        _trustWarnings = [];
        try {
            var raw = appStorage.getItem(STORAGE_KEY_TRUST_DIR);
            if (!raw) return;
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return;
            _aliasTrustByAlias = (parsed.aliases && typeof parsed.aliases === 'object') ? parsed.aliases : {};
            _trustWarnings = Array.isArray(parsed.warnings) ? parsed.warnings : [];
            normalizeTrustState();
        } catch (e) {
            _aliasTrustByAlias = {};
            _trustWarnings = [];
        }
    }

    function persistTrustState() {
        try {
            appStorage.setItem(STORAGE_KEY_TRUST_DIR, JSON.stringify({
                v: 1,
                aliases: _aliasTrustByAlias,
                warnings: _trustWarnings
            }));
        } catch (e) {
            // ignore storage errors
        }
    }

    function registerTrustWarning(warning) {
        if (!warning || !warning.id) return false;
        for (var i = 0; i < _trustWarnings.length; i++) {
            if (_trustWarnings[i] && _trustWarnings[i].id === warning.id) {
                return false;
            }
        }
        warning.acked = false;
        _trustWarnings.unshift(warning);
        persistTrustState();
        return true;
    }

    function updateAliasTrust(entry) {
        if (!entry || !entry.kid || !Array.isArray(entry.aliases)) return false;
        var changed = false;
        entry.aliases.forEach(function (alias) {
            var normalized = normalizeAlias(alias);
            if (!normalized) return;
            var trust = _aliasTrustByAlias[normalized];
            if (!trust) {
                _aliasTrustByAlias[normalized] = {
                    alias: normalized,
                    trustedKid: entry.kid,
                    trustedFingerprint: entry.fingerprint || '',
                    currentKid: entry.kid,
                    currentFingerprint: entry.fingerprint || '',
                    firstSeenAt: entry.firstSeenAt || Date.now(),
                    lastSeenAt: Date.now(),
                    warningCount: 0,
                    verificationStatus: VERIFY_STATUS_TOFU,
                    tofuAt: Date.now(),
                    verifiedAt: 0,
                    verifiedFingerprint: '',
                    verificationMethod: ''
                };
                changed = true;
                return;
            }

            trust.lastSeenAt = Date.now();
            if ((trust.currentKid || '') === entry.kid && (trust.currentFingerprint || '') === (entry.fingerprint || '')) {
                return;
            }

            trust.warningCount = Number(trust.warningCount || 0) + 1;
            var warningId = 'trust:' + normalized + ':' + (trust.currentKid || 'none') + ':' + entry.kid + ':' + (entry.fingerprint || 'none');
            registerTrustWarning({
                id: warningId,
                type: 'key-change',
                alias: normalized,
                trustedKid: trust.trustedKid || '',
                trustedFingerprint: trust.trustedFingerprint || '',
                previousKid: trust.currentKid || '',
                previousFingerprint: trust.currentFingerprint || '',
                currentKid: entry.kid,
                currentFingerprint: entry.fingerprint || '',
                detectedAt: Date.now()
            });
            trust.currentKid = entry.kid;
            trust.currentFingerprint = entry.fingerprint || '';
            trust.lastWarningId = warningId;
            trust.verificationStatus = VERIFY_STATUS_CHANGED;
            trust.verifiedAt = 0;
            trust.verifiedFingerprint = '';
            trust.verificationMethod = '';
            changed = true;
        });
        if (changed) persistTrustState();
        return changed;
    }

    function upsertPublicBundle(bundle, fallbackAliases) {
        if (!bundle || !bundle.pub || !bundle.kid) return false;
        var kid = String(bundle.kid || '').trim();
        if (!kid) return false;
        var previousEntry = _publicDirectoryByKid[kid] || null;

        var aliasSet = new Set();
        (bundle.aliases || []).forEach(function (alias) {
            var n = normalizeAlias(alias);
            if (n) aliasSet.add(n);
        });
        (fallbackAliases || []).forEach(function (alias) {
            var n = normalizeAlias(alias);
            if (n) aliasSet.add(n);
        });

        if (aliasSet.size === 0) {
            aliasSet.add(kid);
        }
        var normalizedAliases = Array.from(aliasSet).filter(Boolean).sort();
        var nextFingerprint = getPublicFingerprint(bundle.pub);
        var nextIdKid = bundle.idKid ? String(bundle.idKid) : '';
        var nextIdPub = bundle.idPub || null;
        var nextIdFingerprint = nextIdPub ? getPublicFingerprint(nextIdPub) : '';
        var nextSpkSig = bundle.spkSig ? String(bundle.spkSig) : '';
        var nextSigAlg = bundle.sigAlg ? String(bundle.sigAlg) : '';
        var nextSigStatus = bundle.sigStatus ? String(bundle.sigStatus) : '';
        if (previousEntry) {
            var prevAliases = Array.isArray(previousEntry.aliases)
                ? previousEntry.aliases.filter(Boolean).map(function (a) { return normalizeAlias(a); }).sort()
                : [];
            var aliasesSame = prevAliases.length === normalizedAliases.length &&
                prevAliases.every(function (alias, idx) { return alias === normalizedAliases[idx]; });
            var unchanged = aliasesSame &&
                String(previousEntry.fingerprint || '') === String(nextFingerprint || '') &&
                String(previousEntry.idKid || '') === String(nextIdKid || '') &&
                String(previousEntry.idFingerprint || '') === String(nextIdFingerprint || '') &&
                String(previousEntry.spkSig || '') === String(nextSpkSig || '') &&
                String(previousEntry.sigAlg || '') === String(nextSigAlg || '') &&
                String(previousEntry.sigStatus || '') === String(nextSigStatus || '');
            if (unchanged) {
                return false;
            }
        }

        var now = Date.now();
        _publicDirectoryByKid[kid] = {
            kid: kid,
            pub: bundle.pub,
            aliases: normalizedAliases,
            fingerprint: nextFingerprint,
            idKid: nextIdKid,
            idPub: nextIdPub,
            idFingerprint: nextIdFingerprint,
            spkSig: nextSpkSig,
            sigAlg: nextSigAlg,
            sigStatus: nextSigStatus,
            firstSeenAt: previousEntry && previousEntry.firstSeenAt ? previousEntry.firstSeenAt : now,
            updatedAt: now
        };
        rebuildAliasIndex();
        persistPublicDirectoryState();
        _publicKeyCache.delete(kid);
        var trustChanged = updateAliasTrust(_publicDirectoryByKid[kid]);
        if (trustChanged) {
            notifyStateChanged();
        }
        return true;
    }

    async function getPublicKeyForKid(kid) {
        if (!kid) return null;
        if (_publicKeyCache.has(kid)) return _publicKeyCache.get(kid);
        var entry = _publicDirectoryByKid[kid];
        if (!entry || !entry.pub) return null;
        var key = await importPublicKeyFromJwk(entry.pub);
        _publicKeyCache.set(kid, key);
        return key;
    }

    async function persistPkiRecord(seed, publicJwk, privateJwk, keyId, identityPublicJwk, identityPrivateJwk, identityKeyId, signedPrekeySignature, legacyEntries, createdAt) {
        var encryptedPriv = await encryptStringForStorage(JSON.stringify(privateJwk), seed);
        var encryptedIdentityPriv = identityPrivateJwk
            ? await encryptStringForStorage(JSON.stringify(identityPrivateJwk), seed)
            : null;
        var persistedLegacy = [];
        var rawLegacy = Array.isArray(legacyEntries) ? legacyEntries : [];
        for (var i = 0; i < rawLegacy.length; i++) {
            var entry = rawLegacy[i];
            if (!entry || !entry.kid || !entry.pub || !entry.privJwk) continue;
            try {
                var encryptedLegacyPriv = await encryptStringForStorage(JSON.stringify(entry.privJwk), seed);
                persistedLegacy.push({
                    kid: String(entry.kid),
                    pub: entry.pub,
                    priv: encryptedLegacyPriv,
                    updatedAt: Number(entry.updatedAt || Date.now()) || Date.now()
                });
            } catch (e) {
                // ignore malformed legacy entries
            }
        }
        persistedLegacy.sort(function (a, b) {
            return (Number(b.updatedAt || 0) || 0) - (Number(a.updatedAt || 0) || 0);
        });
        persistedLegacy = persistedLegacy.slice(0, MAX_LEGACY_PREKEYS);
        try {
            appStorage.setItem(STORAGE_KEY_PKI_RECORD, JSON.stringify({
                v: 3,
                kid: keyId,
                pub: publicJwk,
                priv: encryptedPriv,
                idKid: identityKeyId || '',
                idPub: identityPublicJwk || null,
                idPriv: encryptedIdentityPriv,
                spkSig: signedPrekeySignature || '',
                spkSigAlg: SIGNED_PREKEY_ALG,
                createdAt: Number(createdAt || Date.now()) || Date.now(),
                legacy: persistedLegacy,
                updatedAt: Date.now()
            }));
        } catch (e) {
            // ignore storage errors
        }
    }

    async function generateIdentitySigningMaterial() {
        var keyPair = await window.crypto.subtle.generateKey(
            {
                name: 'ECDSA',
                namedCurve: 'P-256'
            },
            true,
            ['sign', 'verify']
        );
        var publicJwk = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);
        var privateJwk = await window.crypto.subtle.exportKey('jwk', keyPair.privateKey);
        var keyId = await computeKeyIdFromPublicJwk(publicJwk);
        return {
            keyPair: keyPair,
            publicJwk: publicJwk,
            privateJwk: privateJwk,
            keyId: keyId
        };
    }

    async function loadPkiRecord(seed) {
        var raw = null;
        try {
            raw = appStorage.getItem(STORAGE_KEY_PKI_RECORD);
        } catch (e) {
            raw = null;
        }
        if (!raw) return false;

        var parsed = null;
        try {
            parsed = JSON.parse(raw);
        } catch (e) {
            return false;
        }
        if (!parsed || !parsed.pub || !parsed.priv || !parsed.kid) return false;

        try {
            var privJson = await decryptStringFromStorage(parsed.priv, seed);
            var privateJwk = JSON.parse(privJson);
            var publicJwk = parsed.pub;

            var importedPrivate = await importPrivateKeyFromJwk(privateJwk);
            var importedPublic = await importPublicKeyFromJwk(publicJwk);
            var computedKid = await computeKeyIdFromPublicJwk(publicJwk);
            var keyId = parsed.kid || computedKid;
            var identityPublicJwk = parsed.idPub || null;
            var identityPrivateJwk = null;
            var identityPublicKey = null;
            var identityPrivateKey = null;
            var identityKeyId = parsed.idKid || '';
            var signedPrekeySignature = (parsed.spkSig || '').toString();
            var activeCreatedAt = Number(parsed.createdAt || parsed.updatedAt || Date.now()) || Date.now();
            var legacyEntriesForPersist = [];
            var shouldPersistUpgrade = false;
            _pkiLegacyByKid = {};

            if (!parsed.createdAt) {
                shouldPersistUpgrade = true;
            }

            var rawLegacy = Array.isArray(parsed.legacy) ? parsed.legacy : [];
            for (var l = 0; l < rawLegacy.length; l++) {
                var legacyRaw = rawLegacy[l];
                if (!legacyRaw || !legacyRaw.kid || !legacyRaw.pub || !legacyRaw.priv) {
                    shouldPersistUpgrade = true;
                    continue;
                }
                var legacyKid = String(legacyRaw.kid || '').trim();
                if (!legacyKid || legacyKid === keyId) {
                    shouldPersistUpgrade = true;
                    continue;
                }
                try {
                    var legacyPrivJson = await decryptStringFromStorage(legacyRaw.priv, seed);
                    var legacyPrivateJwk = JSON.parse(legacyPrivJson);
                    var legacyPrivateKey = await importPrivateKeyFromJwk(legacyPrivateJwk);
                    var legacyUpdatedAt = Number(legacyRaw.updatedAt || Date.now()) || Date.now();
                    rememberLegacyPrekey(legacyKid, legacyRaw.pub, legacyPrivateKey, legacyUpdatedAt);
                    legacyEntriesForPersist.push({
                        kid: legacyKid,
                        pub: legacyRaw.pub,
                        privJwk: legacyPrivateJwk,
                        updatedAt: legacyUpdatedAt
                    });
                } catch (e) {
                    shouldPersistUpgrade = true;
                }
            }
            trimLegacyPrekeys(MAX_LEGACY_PREKEYS);
            if (legacyEntriesForPersist.length > MAX_LEGACY_PREKEYS) {
                legacyEntriesForPersist = legacyEntriesForPersist
                    .sort(function (a, b) { return (Number(b.updatedAt || 0) || 0) - (Number(a.updatedAt || 0) || 0); })
                    .slice(0, MAX_LEGACY_PREKEYS);
                shouldPersistUpgrade = true;
            }

            if (parsed.idPriv) {
                try {
                    var idPrivJson = await decryptStringFromStorage(parsed.idPriv, seed);
                    identityPrivateJwk = JSON.parse(idPrivJson);
                } catch (e) {
                    identityPrivateJwk = null;
                    shouldPersistUpgrade = true;
                }
            }

            if (identityPublicJwk && identityPrivateJwk) {
                identityPublicKey = await importIdentityPublicKeyFromJwk(identityPublicJwk);
                identityPrivateKey = await importIdentityPrivateKeyFromJwk(identityPrivateJwk);
                if (!identityKeyId) {
                    identityKeyId = await computeKeyIdFromPublicJwk(identityPublicJwk);
                    shouldPersistUpgrade = true;
                }
            } else {
                var generatedIdentity = await generateIdentitySigningMaterial();
                identityPublicJwk = generatedIdentity.publicJwk;
                identityPrivateJwk = generatedIdentity.privateJwk;
                identityPublicKey = generatedIdentity.keyPair.publicKey;
                identityPrivateKey = generatedIdentity.keyPair.privateKey;
                identityKeyId = generatedIdentity.keyId;
                shouldPersistUpgrade = true;
            }

            var verifyResult = await verifySignedPrekeyPayload({
                kid: keyId,
                pub: publicJwk,
                idKid: identityKeyId,
                idPub: identityPublicJwk,
                spkSig: signedPrekeySignature
            });
            if (!verifyResult.ok) {
                signedPrekeySignature = await signSignedPrekey(identityPrivateKey, keyId, publicJwk, identityKeyId);
                shouldPersistUpgrade = true;
            }

            _pkiPrivateKey = importedPrivate;
            _pkiPublicKey = importedPublic;
            _pkiPublicJwk = publicJwk;
            _pkiKeyId = keyId;
            _pkiCreatedAt = activeCreatedAt;
            _identityPublicJwk = identityPublicJwk;
            _identityPrivateKey = identityPrivateKey;
            _identityPublicKey = identityPublicKey;
            _identityKeyId = identityKeyId;
            _signedPrekeySignature = signedPrekeySignature;
            _pkiReady = true;

            if (shouldPersistUpgrade) {
                await persistPkiRecord(
                    seed,
                    publicJwk,
                    privateJwk,
                    keyId,
                    identityPublicJwk,
                    identityPrivateJwk,
                    identityKeyId,
                    signedPrekeySignature,
                    legacyEntriesForPersist,
                    activeCreatedAt
                );
            }

            upsertPublicBundle({
                kid: keyId,
                pub: publicJwk,
                aliases: getSelfAliases(),
                idKid: identityKeyId,
                idPub: identityPublicJwk,
                spkSig: signedPrekeySignature,
                sigAlg: SIGNED_PREKEY_ALG,
                sigStatus: 'self'
            }, getSelfAliases());
            return true;
        } catch (e) {
            return false;
        }
    }

    async function generateAndStorePki(seed) {
        var keyPair = await window.crypto.subtle.generateKey(
            {
                name: 'RSA-OAEP',
                modulusLength: 2048,
                publicExponent: new Uint8Array([1, 0, 1]),
                hash: 'SHA-256'
            },
            true,
            ['encrypt', 'decrypt']
        );

        var publicJwk = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);
        var privateJwk = await window.crypto.subtle.exportKey('jwk', keyPair.privateKey);
        var keyId = await computeKeyIdFromPublicJwk(publicJwk);
        var identityMaterial = await generateIdentitySigningMaterial();
        var signedPrekeySignature = await signSignedPrekey(
            identityMaterial.keyPair.privateKey,
            keyId,
            publicJwk,
            identityMaterial.keyId
        );

        await persistPkiRecord(
            seed,
            publicJwk,
            privateJwk,
            keyId,
            identityMaterial.publicJwk,
            identityMaterial.privateJwk,
            identityMaterial.keyId,
            signedPrekeySignature,
            [],
            Date.now()
        );

        _pkiPrivateKey = keyPair.privateKey;
        _pkiPublicKey = keyPair.publicKey;
        _pkiPublicJwk = publicJwk;
        _pkiKeyId = keyId;
        _pkiCreatedAt = Date.now();
        _pkiLegacyByKid = {};
        _identityPublicJwk = identityMaterial.publicJwk;
        _identityPrivateKey = identityMaterial.keyPair.privateKey;
        _identityPublicKey = identityMaterial.keyPair.publicKey;
        _identityKeyId = identityMaterial.keyId;
        _signedPrekeySignature = signedPrekeySignature;
        _pkiReady = true;

        upsertPublicBundle({
            kid: keyId,
            pub: publicJwk,
            aliases: getSelfAliases(),
            idKid: identityMaterial.keyId,
            idPub: identityMaterial.publicJwk,
            spkSig: signedPrekeySignature,
            sigAlg: SIGNED_PREKEY_ALG,
            sigStatus: 'self'
        }, getSelfAliases());
    }

    function clearLoadedState() {
        resetPqWorker('Chat keys cleared');
        _manualKey = null;
        _hasManualKey = false;
        _keyOrigin = '';
        _lastLoginSeed = '';

        _pkiReady = false;
        _pkiKeyId = '';
        _pkiPublicJwk = null;
        _pkiPublicKey = null;
        _pkiPrivateKey = null;
        _identityKeyId = '';
        _identityPublicJwk = null;
        _identityPublicKey = null;
        _identityPrivateKey = null;
        _signedPrekeySignature = '';
        _pkiCreatedAt = 0;
        _pkiLegacyByKid = {};

        clearDecryptCache();
    }

    function hasPassphrase() {
        if (_keyMode === KEY_MODE_LOGIN) return !!_pkiReady;
        return !!_hasManualKey;
    }

    function notifyStateChanged() {
        var unackedWarnings = getUnackedTrustWarnings();
        var peers = getKnownPeers();
        var verificationPendingCount = peers.filter(function (peer) {
            return peer && !peer.isVerified;
        }).length;
        window.dispatchEvent(new CustomEvent('chat-e2ee-state-changed', {
            detail: {
                enabled: _enabled,
                hasKey: hasPassphrase(),
                keyMode: _keyMode,
                keyOrigin: _keyOrigin,
                identityReady: !!(_identityPublicKey && _identityPrivateKey && _identityKeyId),
                signedPrekeyReady: !!_signedPrekeySignature,
                knownPeerCount: peers.length,
                verificationPendingCount: verificationPendingCount,
                trustWarningCount: unackedWarnings.length,
                latestTrustWarning: unackedWarnings.length ? unackedWarnings[0] : null
            }
        }));
    }

    function notifyCacheUpdated() {
        window.dispatchEvent(new Event('chat-e2ee-cache-updated'));
    }

    // Replaying a long history can complete many decryptions together.
    // Batch their redraws, including in background tabs where animation frames stop.
    var cacheUpdateTimer = null;
    function scheduleCacheUpdate() {
        if (cacheUpdateTimer !== null) return;
        cacheUpdateTimer = setTimeout(function () {
            cacheUpdateTimer = null;
            notifyCacheUpdated();
        }, 16);
    }

    function clearDecryptCache() {
        _decryptCache.clear();
        notifyCacheUpdated();
    }

    function invalidateDecryptRetryCache() {
        var changed = false;
        _decryptCache.forEach(function (entry, key) {
            if (!entry || entry.status === 'error') {
                _decryptCache.delete(key);
                changed = true;
            }
        });
        if (changed) {
            notifyCacheUpdated();
        }
        return changed;
    }

    function getTrustWarnings() {
        return (_trustWarnings || []).map(function (warning) {
            return Object.assign({}, warning);
        });
    }

    function getKnownPeers() {
        return Object.keys(_aliasTrustByAlias || {}).map(function (alias) {
            var trust = _aliasTrustByAlias[alias];
            if (!trust || typeof trust !== 'object') return null;

            var normalized = normalizeAlias(alias);
            var currentKid = (trust.currentKid || '').toString();
            var trustedKid = (trust.trustedKid || '').toString();
            var currentEntry = currentKid && _publicDirectoryByKid[currentKid] ? _publicDirectoryByKid[currentKid] : null;
            var trustedEntry = trustedKid && _publicDirectoryByKid[trustedKid] ? _publicDirectoryByKid[trustedKid] : null;
            var currentFingerprint = (trust.currentFingerprint || (currentEntry && currentEntry.fingerprint) || '').toString();
            var trustedFingerprint = (trust.trustedFingerprint || (trustedEntry && trustedEntry.fingerprint) || '').toString();
            var relatedWarnings = (_trustWarnings || []).filter(function (warning) {
                return warning && normalizeAlias(warning.alias) === normalized;
            });
            var unackedWarningCount = relatedWarnings.filter(function (warning) {
                return !warning.acked;
            }).length;
            var lastWarningAt = 0;

            relatedWarnings.forEach(function (warning) {
                var detectedAt = Number(warning && warning.detectedAt ? warning.detectedAt : 0);
                if (detectedAt > lastWarningAt) lastWarningAt = detectedAt;
            });

            var hasMismatch = !!currentKid && (
                currentKid !== trustedKid ||
                currentFingerprint !== trustedFingerprint
            );
            var verificationStatus = String(trust.verificationStatus || VERIFY_STATUS_TOFU);
            if (hasMismatch) {
                verificationStatus = VERIFY_STATUS_CHANGED;
            }
            var verifiedAt = Number(trust.verifiedAt || 0) || 0;
            var verifiedFingerprint = (trust.verifiedFingerprint || '').toString();
            var isVerified = (
                verificationStatus === VERIFY_STATUS_VERIFIED &&
                verifiedAt > 0 &&
                !!currentFingerprint &&
                verifiedFingerprint === currentFingerprint
            );
            var verificationCode = getVerificationCode(currentFingerprint || trustedFingerprint || normalized || currentKid || '');

            return {
                alias: normalized,
                trustedKid: trustedKid,
                trustedFingerprint: trustedFingerprint,
                currentKid: currentKid,
                currentFingerprint: currentFingerprint,
                firstSeenAt: Number(trust.firstSeenAt || (currentEntry && currentEntry.firstSeenAt) || 0) || 0,
                lastSeenAt: Number(trust.lastSeenAt || (currentEntry && currentEntry.updatedAt) || 0) || 0,
                lastTrustedAt: Number(trust.lastTrustedAt || 0) || 0,
                warningCount: Number(trust.warningCount || relatedWarnings.length || 0) || 0,
                unackedWarningCount: unackedWarningCount,
                lastWarningAt: lastWarningAt,
                lastWarningId: (trust.lastWarningId || '').toString(),
                identityKid: (currentEntry && currentEntry.idKid ? String(currentEntry.idKid) : ''),
                signatureStatus: (currentEntry && currentEntry.sigStatus ? String(currentEntry.sigStatus) : ''),
                verificationStatus: verificationStatus,
                verifiedAt: verifiedAt,
                verifiedFingerprint: verifiedFingerprint,
                verificationMethod: (trust.verificationMethod || '').toString(),
                verificationCode: verificationCode,
                isVerified: isVerified,
                hasMismatch: hasMismatch,
                isTrusted: !!currentKid && !hasMismatch
            };
        }).filter(function (entry) {
            return !!entry;
        });
    }

    function acknowledgeAllTrustWarnings() {
        var changed = false;
        (_trustWarnings || []).forEach(function (warning) {
            if (warning && !warning.acked) {
                warning.acked = true;
                changed = true;
            }
        });
        if (changed) {
            persistTrustState();
            notifyStateChanged();
        }
        return changed;
    }

    function acknowledgeTrustWarningsForAlias(alias, options) {
        var normalized = normalizeAlias(alias);
        if (!normalized) return false;

        var changed = false;
        (_trustWarnings || []).forEach(function (warning) {
            if (!warning || warning.acked) return;
            if (normalizeAlias(warning.alias) !== normalized) return;
            warning.acked = true;
            changed = true;
        });

        if (changed) {
            persistTrustState();
            if (!options || !options.skipNotify) {
                notifyStateChanged();
            }
        }
        return changed;
    }

    function trustCurrentKey(alias) {
        var normalized = normalizeAlias(alias);
        if (!normalized) return false;

        var trust = _aliasTrustByAlias[normalized];
        if (!trust || typeof trust !== 'object') return false;

        var currentKid = (trust.currentKid || '').toString();
        if (!currentKid) return false;

        var currentEntry = _publicDirectoryByKid[currentKid] || null;
        var currentFingerprint = (trust.currentFingerprint || (currentEntry && currentEntry.fingerprint) || '').toString();
        var changed = false;

        if (trust.currentFingerprint !== currentFingerprint) {
            trust.currentFingerprint = currentFingerprint;
            changed = true;
        }
        if ((trust.trustedKid || '') !== currentKid) {
            trust.trustedKid = currentKid;
            changed = true;
        }
        if ((trust.trustedFingerprint || '') !== currentFingerprint) {
            trust.trustedFingerprint = currentFingerprint;
            changed = true;
        }
        if (Number(trust.warningCount || 0) !== 0) {
            trust.warningCount = 0;
            changed = true;
        }
        if (trust.lastWarningId) {
            trust.lastWarningId = '';
            changed = true;
        }
        if (trust.verificationStatus !== VERIFY_STATUS_TOFU) {
            trust.verificationStatus = VERIFY_STATUS_TOFU;
            changed = true;
        }
        if (Number(trust.verifiedAt || 0) !== 0) {
            trust.verifiedAt = 0;
            changed = true;
        }
        if (trust.verifiedFingerprint) {
            trust.verifiedFingerprint = '';
            changed = true;
        }
        if (trust.verificationMethod) {
            trust.verificationMethod = '';
            changed = true;
        }
        if (typeof trust.tofuAt !== 'number' || !trust.tofuAt) {
            trust.tofuAt = Date.now();
            changed = true;
        }

        trust.lastTrustedAt = Date.now();
        changed = acknowledgeTrustWarningsForAlias(normalized, { skipNotify: true }) || changed;

        if (changed) {
            persistTrustState();
            notifyStateChanged();
        }
        return changed;
    }

    function verifyCurrentKey(alias, options) {
        var normalized = normalizeAlias(alias);
        if (!normalized) return false;

        var trust = _aliasTrustByAlias[normalized];
        if (!trust || typeof trust !== 'object') return false;

        var currentKid = (trust.currentKid || '').toString();
        if (!currentKid) return false;

        var currentEntry = _publicDirectoryByKid[currentKid] || null;
        var currentFingerprint = (trust.currentFingerprint || (currentEntry && currentEntry.fingerprint) || '').toString();
        if (!currentFingerprint) return false;

        var changed = false;
        if ((trust.trustedKid || '') !== currentKid) {
            trust.trustedKid = currentKid;
            changed = true;
        }
        if ((trust.trustedFingerprint || '') !== currentFingerprint) {
            trust.trustedFingerprint = currentFingerprint;
            changed = true;
        }
        if (Number(trust.warningCount || 0) !== 0) {
            trust.warningCount = 0;
            changed = true;
        }
        if (trust.lastWarningId) {
            trust.lastWarningId = '';
            changed = true;
        }

        var method = options && options.method ? String(options.method) : 'manual-verify';
        if ((trust.verificationStatus || '') !== VERIFY_STATUS_VERIFIED) {
            trust.verificationStatus = VERIFY_STATUS_VERIFIED;
            changed = true;
        }
        if ((trust.verifiedFingerprint || '') !== currentFingerprint) {
            trust.verifiedFingerprint = currentFingerprint;
            changed = true;
        }
        if ((trust.verificationMethod || '') !== method) {
            trust.verificationMethod = method;
            changed = true;
        }
        trust.verifiedAt = Date.now();
        trust.lastTrustedAt = trust.verifiedAt;
        if (typeof trust.tofuAt !== 'number' || !trust.tofuAt) {
            trust.tofuAt = trust.verifiedAt;
            changed = true;
        }

        changed = acknowledgeTrustWarningsForAlias(normalized, { skipNotify: true }) || changed;
        persistTrustState();
        notifyStateChanged();
        return changed || true;
    }

    function getKeyMode() {
        return _keyMode;
    }

    function resolveKidForAlias(alias) {
        var normalized = normalizeAlias(alias);
        if (!normalized) return '';
        if (_aliasToKid[normalized]) return _aliasToKid[normalized];

        if (window.lookupWhoLoginUsername && typeof window.lookupWhoLoginUsername === 'function') {
            try {
                var loginName = window.lookupWhoLoginUsername(normalized);
                var loginAlias = normalizeAlias(loginName);
                if (loginAlias && _aliasToKid[loginAlias]) return _aliasToKid[loginAlias];
            } catch (e) {
                // ignore lookup errors
            }
        }

        return '';
    }

    async function getRecipientsForAll() {
        var recipients = new Set();

        var manager = window.loginManager;
        var game = manager && typeof manager.getActiveGameState === 'function' ? manager.getActiveGameState() : null;
        if (game && game.gameName) {
            var login = manager.getUsername ? manager.getUsername() : '';
            if (!game.verified || !login || String(game.username || '').toUpperCase() !== String(login).toUpperCase()) {
                throw new Error('GAME_CONTEXT_UNVERIFIED');
            }
            var abort = new AbortController();
            var timeout = setTimeout(function () { abort.abort(); }, 4000);
            try {
                var params = new URLSearchParams({ kom: 'GAMEINFO', navn: login, name: game.gameName });
                var response = await fetch('/terning.html?' + params, { credentials: 'same-origin', cache: 'no-store', signal: abort.signal });
                if (!response.ok) throw new Error('GAME_CHAT_MEMBERS_UNAVAILABLE');
                var fields = {};
                (await response.text()).split('|').forEach(function (part) {
                    var separator = part.indexOf('=');
                    if (separator > 0) fields[part.slice(0, separator)] = part.slice(separator + 1);
                });
                var currentGame = manager.getActiveGameState();
                if (fields.name !== game.gameName || !fields.gm || String(fields.gm).toUpperCase() !== String(game.gm).toUpperCase()
                    || !currentGame.verified || currentGame.gameName !== game.gameName || currentGame.sessionEpoch !== game.sessionEpoch) {
                    throw new Error('GAME_CHAT_CONTEXT_CHANGED');
                }
                recipients.add(normalizeAlias(fields.gm));
                String(fields.players || '').split(',').forEach(function (entry) {
                    var separator = entry.indexOf(':');
                    if (separator > 0 && /^accepted(?:\*|$)/i.test(entry.slice(separator + 1))) {
                        recipients.add(normalizeAlias(entry.slice(0, separator)));
                    }
                });
                getSelfAliases().forEach(function (alias) { recipients.delete(alias); });
                return Array.from(recipients);
            } finally { clearTimeout(timeout); }
        }

        if (Array.isArray(window.lastWhoUsers)) {
            window.lastWhoUsers.forEach(function (user) {
                if (!user) return;
                if (user.name) recipients.add(normalizeAlias(user.name));
                if (user.username) recipients.add(normalizeAlias(user.username));
            });
        }

        try {
            var storedList = appStorage.getItem('coc_keeper_player_list');
            if (storedList) {
                var parsed = JSON.parse(storedList);
                if (Array.isArray(parsed)) {
                    parsed.forEach(function (name) {
                        var n = normalizeAlias(name);
                        if (n) recipients.add(n);
                    });
                }
            }
        } catch (e) {
            // ignore
        }

        recipients.add('SL');
        recipients.delete('');

        var selfAliases = new Set(getSelfAliases());
        selfAliases.forEach(function (alias) {
            recipients.delete(alias);
        });

        return Array.from(recipients);
    }

    function sendControlMessage(recipient, prefix, payloadObj) {
        if (!window.TSimWebSocket || !window.TSimWebSocket.isConnected || !window.TSimWebSocket.isConnected()) {
            return false;
        }
        var encoded = encodeJsonPayload(payloadObj || {});
        var message = prefix + encoded;
        return !!window.TSimWebSocket.chat(recipient || 'ALL', message, { navn: getSenderSessionName() });
    }

    function buildLocalPublicBundlePayload(nowTs) {
        var now = Number(nowTs || Date.now());
        return {
            pq: pqSelf && pqSelf.keys.kid === _pkiKeyId ? {keys:pqSelf.keys,binding:pqSelf.binding} : undefined,
            v: 2,
            kid: _pkiKeyId,
            pub: _pkiPublicJwk,
            aliases: getSelfAliases(),
            ts: now,
            idKid: _identityKeyId || '',
            idPub: _identityPublicJwk || null,
            spkSig: _signedPrekeySignature || '',
            sigAlg: SIGNED_PREKEY_ALG
        };
    }

    function maybeAnnouncePublicKey(recipient) {
        if (!_pkiReady || !_pkiPublicJwk || !_pkiKeyId) return false;
        if (!_identityPublicJwk || !_identityKeyId || !_signedPrekeySignature) return false;
        var target = recipient || 'ALL';
        var now = Date.now();
        if (target === 'ALL' && (now - _lastAnnounceAt) < 15000) {
            return false;
        }
        var payload = buildLocalPublicBundlePayload(now);
        var sent = sendControlMessage(target, CONTROL_PUBKEY_PREFIX, payload);
        if (sent && target === 'ALL') _lastAnnounceAt = now;
        return sent;
    }

    function requestRecipientKey(alias) {
        var raw = (alias || '').toString().trim();
        if (!raw) return false;
        return sendControlMessage(raw, CONTROL_KEYREQ_PREFIX, {
            v: 1,
            aliases: getSelfAliases(),
            ts: Date.now()
        });
    }

    function delayMs(ms) {
        return new Promise(function (resolve) {
            setTimeout(resolve, ms);
        });
    }

    async function waitForRecipientKey(alias, timeoutMs) {
        var normalized = normalizeAlias(alias);
        if (!normalized) return '';
        var maxWait = Number(timeoutMs) || 2600;
        var start = Date.now();
        var kid = resolveKidForAlias(normalized);
        if (kid) return kid;

        // Request immediately, then retry while waiting.
        requestRecipientKey(normalized);
        while ((Date.now() - start) < maxWait) {
            await delayMs(240);
            kid = resolveKidForAlias(normalized);
            if (kid) return kid;
            if ((Date.now() - start) > 600) {
                requestRecipientKey(normalized);
            }
        }
        return '';
    }

    async function ingestPublicBundle(bundle, fallbackAliases, options) {
        if (!bundle || !bundle.pub || !bundle.kid) return false;
        var normalizedBundle = Object.assign({}, bundle);
        var hasPhase3Fields = !!(normalizedBundle.idPub || normalizedBundle.idKid || normalizedBundle.spkSig);
        if (hasPhase3Fields) {
            var verifyResult = await verifySignedPrekeyPayload(normalizedBundle);
            if (!verifyResult.ok) {
                return false;
            }
            normalizedBundle.idKid = verifyResult.identityKid || normalizedBundle.idKid || '';
            normalizedBundle.sigAlg = SIGNED_PREKEY_ALG;
            normalizedBundle.sigStatus = 'verified';
        } else if (!options || !options.skipLegacyStatus) {
            normalizedBundle.sigStatus = 'legacy-unsigned';
        }
        if (bundle.pq && (!hasPhase3Fields || !await pqAccept(bundle))) return false;
        var changed = upsertPublicBundle(normalizedBundle, fallbackAliases);
        if (changed) {
            invalidateDecryptRetryCache();
        }
        return changed;
    }

    async function tryLoadLoginKey(force) {
        // A missing record is meaningful only after the per-user database is loaded.
        await appStorage.ready;
        if (_keyMode !== KEY_MODE_LOGIN) return false;

        var seedInfo = getLoginSeed();
        if (!seedInfo || !seedInfo.seed) {
            if (_pkiReady) {
                clearLoadedState();
                notifyStateChanged();
            }
            return false;
        }

        var seed = String(seedInfo.seed);
        if (_loginLoadPromise && _loginLoadSeed === seed) {
            return _loginLoadPromise;
        }

        if (!force && _pkiReady && _lastLoginSeed === seed && (pqSelf || !pqRequired())) {
            return true;
        }

        var loadRun = (async function () {
            _keyOrigin = 'login:' + ((seedInfo.source || '').toString().trim() || 'unknown');

            var loaded = await loadPkiRecord(seed);
            if (!loaded) {
                await generateAndStorePki(seed);
            }

            await pqInit(seed);
            _lastLoginSeed = seed;
            // Always trigger one render pass after login-key init so
            // previously loaded encrypted history can decrypt immediately.
            var invalidated = invalidateDecryptRetryCache();
            if (!invalidated) {
                notifyCacheUpdated();
            }
            notifyStateChanged();
            maybeAnnouncePublicKey('ALL');
            return true;
        })();

        _loginLoadPromise = loadRun;
        _loginLoadSeed = seed;
        try {
            return await loadRun;
        } finally {
            if (_loginLoadPromise === loadRun) {
                _loginLoadPromise = null;
                _loginLoadSeed = '';
            }
        }
    }

    async function useLoginKey() {
        _keyMode = KEY_MODE_LOGIN;
        saveKeyModeState();
        var ok = await tryLoadLoginKey(true);
        if (!ok) {
            throw new Error('Login key unavailable. Log in first, or enable Remember Me in Login.');
        }
    }

    async function rotateLoginKey(options) {
        var opts = options || {};
        if (_keyMode !== KEY_MODE_LOGIN) {
            throw new Error('Key rotation is only available in login-key mode.');
        }
        var ready = await tryLoadLoginKey(false);
        if (!ready || !_pkiReady || !_pkiPrivateKey || !_pkiPublicJwk || !_pkiKeyId) {
            throw new Error('Login key unavailable for rotation.');
        }
        if (!_identityPrivateKey || !_identityPublicJwk || !_identityKeyId) {
            throw new Error('Identity key unavailable for rotation.');
        }

        var seedInfo = getLoginSeed();
        if (!seedInfo || !seedInfo.seed) {
            throw new Error('Login seed unavailable for rotation.');
        }
        var seed = String(seedInfo.seed);
        var previousKid = _pkiKeyId;

        var legacyEntries = await exportLegacyEntriesForPersist(true);
        var identityPrivateJwk = await window.crypto.subtle.exportKey('jwk', _identityPrivateKey);
        var newKeyPair = await window.crypto.subtle.generateKey(
            {
                name: 'RSA-OAEP',
                modulusLength: 2048,
                publicExponent: new Uint8Array([1, 0, 1]),
                hash: 'SHA-256'
            },
            true,
            ['encrypt', 'decrypt']
        );
        var newPublicJwk = await window.crypto.subtle.exportKey('jwk', newKeyPair.publicKey);
        var newPrivateJwk = await window.crypto.subtle.exportKey('jwk', newKeyPair.privateKey);
        var newKid = await computeKeyIdFromPublicJwk(newPublicJwk);
        var newSignature = await signSignedPrekey(_identityPrivateKey, newKid, newPublicJwk, _identityKeyId);

        await persistPkiRecord(
            seed,
            newPublicJwk,
            newPrivateJwk,
            newKid,
            _identityPublicJwk,
            identityPrivateJwk,
            _identityKeyId,
            newSignature,
            legacyEntries,
            Date.now()
        );

        var reloaded = await loadPkiRecord(seed);
        if (!reloaded) {
            throw new Error('Rotation persisted, but reload failed.');
        }
        await pqInit(seed);

        clearDecryptCache();
        notifyStateChanged();
        if (opts.announce !== false) {
            maybeAnnouncePublicKey('ALL');
        }

        return {
            rotated: true,
            oldKid: previousKid,
            newKid: _pkiKeyId,
            legacyCount: Object.keys(_pkiLegacyByKid || {}).length
        };
    }

    async function setPassphrase(passphrase) {
        var trimmed = (passphrase || '').toString();
        if (!trimmed) {
            throw new Error('Passphrase cannot be empty.');
        }
        resetPqWorker('Manual chat key selected');
        _keyMode = KEY_MODE_MANUAL;
        saveKeyModeState();
        _manualKey = await deriveManualKey(trimmed);
        _hasManualKey = true;
        _keyOrigin = 'manual';
        clearDecryptCache();
        notifyStateChanged();
    }

    function clearPassphrase() {
        resetPqWorker('Chat keys cleared');
        _keyMode = KEY_MODE_MANUAL;
        saveKeyModeState();
        _manualKey = null;
        _hasManualKey = false;
        _keyOrigin = '';
        clearDecryptCache();
        notifyStateChanged();
    }

    function setEnabled(enabled) {
        _enabled = !!enabled;
        saveEnabledState();
        notifyStateChanged();

        if (_enabled && _keyMode === KEY_MODE_LOGIN) {
            tryLoadLoginKey(false).catch(function () {
                // best effort
            });
        }
    }

    function isEnabled() {
        return !!_enabled;
    }

    function isEncryptedMessage(message) {
        return !!parseEnvelopeV1(message) || !!parseEnvelopeV2(message) ||
            String(normalizeEnvelopeSource(message,'E2EE3:') || '').startsWith('E2EE3:');
    }

    async function encryptMessageV1(plainText) {
        if (!_hasManualKey || !_manualKey) {
            throw new Error('E2EE key is not set.');
        }
        var iv = new Uint8Array(12);
        window.crypto.getRandomValues(iv);
        var cipherBuf = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: iv },
            _manualKey,
            new TextEncoder().encode((plainText || '').toString())
        );
        return ENVELOPE_V1_PREFIX + base64UrlEncode(iv) + '.' + base64UrlEncode(new Uint8Array(cipherBuf));
    }

    async function decryptMessageV1(message) {
        var parsed = parseEnvelopeV1(message);
        if (!parsed) return message;
        if (!_hasManualKey || !_manualKey) {
            throw new Error('Missing E2EE key.');
        }
        var iv = base64UrlDecode(parsed.iv);
        var ct = base64UrlDecode(parsed.ct);
        var plainBuf = await window.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: iv },
            _manualKey,
            ct
        );
        return new TextDecoder().decode(plainBuf);
    }

    async function getLiveChatKeys(recipients, chatId) {
        const result = new Map();
        const socket = window.TSimWebSocket;
        if (!socket?.chatDeviceKeys || !recipients.length) return result;
        const devices = await socket.chatDeviceKeys(recipients, chatId);
        for (const device of devices) {
            const login = normalizeAlias(device.login);
            if (!recipients.includes(login)) continue;
            const bundle = decodeJsonPayload(device.bundle);
            const kid = bundle.kid;
            if (!kid || !bundle.pub || await computeKeyIdFromPublicJwk(bundle.pub) !== kid ||
                !(await verifySignedPrekeyPayload(bundle)).ok) {
                throw Error('Invalid device key for ' + login);
            }
            if (pqRequired() && (!bundle.pq || !await pqAccept(bundle))) {
                throw Error('Missing recipient PQ key for ' + login);
            }
            if (!result.has(login)) result.set(login,new Map());
            result.get(login).set(kid,bundle.pub);
        }
        return result;
    }

    async function encryptMessageV2(plainText, recipientHint, chatId) {
        if (!_pkiReady || !_pkiPrivateKey || !_pkiPublicKey || !_pkiKeyId) {
            throw new Error('Login key unavailable for E2EE.');
        }
        if (!_identityKeyId || !_identityPublicJwk || !_signedPrekeySignature) {
            throw new Error('Signed prekey unavailable for E2EE.');
        }

        var recipients = [];
        if (recipientHint && String(recipientHint).toUpperCase() !== 'ALL') {
            recipients = [normalizeAlias(recipientHint)];
        } else {
            recipients = await getRecipientsForAll();
        }

        var requiredKidSet = new Set();
        var missingRecipients = [];
        const senderKid = _pkiKeyId;
        const live = await getLiveChatKeys(recipients, chatId);
        const livePublic = new Map();

        recipients.forEach(function (alias) {
            const devices = live.get(alias);
            if (devices) {
                const trust = _aliasTrustByAlias[alias];
                for (const [id,pub] of devices) {
                    if ((pqRequired() || trust?.verifiedFingerprint) && trust?.trustedKid !== id) {
                        throw Error('Verify chat key for ' + alias);
                    }
                    requiredKidSet.add(id);
                    livePublic.set(id,pub);
                }
                return;
            }
            var kid = resolveKidForAlias(alias);
            if (kid) {
                requiredKidSet.add(kid);
            } else if (alias) {
                missingRecipients.push(alias);
            }
        });

        requiredKidSet.add(_pkiKeyId);

        if (missingRecipients.length > 0) {
            var stillMissing = [];
            await Promise.all(missingRecipients.map(async function (alias) {
                var waitedKid = await waitForRecipientKey(alias, 1600);
                if (waitedKid) {
                    requiredKidSet.add(waitedKid);
                } else {
                    stillMissing.push(alias);
                }
            }));
            missingRecipients = stillMissing;
        }

        if (missingRecipients.length > 0) {
            missingRecipients.forEach(requestRecipientKey);
            throw new Error('Missing recipient key for ' + missingRecipients.join(', ') + '. Ask them to open chat once.');
        }

        if (_pkiKeyId !== senderKid) throw Error('Chat key changed. Retry sending.');
        if (requiredKidSet.size <= 1) {
            if (missingRecipients.length > 0) {
                missingRecipients.forEach(function (alias) {
                    requestRecipientKey(alias);
                });
                throw new Error('No recipient public keys available yet. Ask recipients to open chat once.');
            }
            throw new Error('No recipient available for encrypted message.');
        }

        if (pqRequired()) {
            if (!pqSelf || pqSelf.keys.kid !== _pkiKeyId) throw Error('PQ login required');
            for (const alias of recipients) {
                const trust = _aliasTrustByAlias[normalizeAlias(alias)];
                if (!trust || trust.trustedKid !== resolveKidForAlias(alias)) throw Error('Verify chat key for ' + alias);
            }
            const keys = Array.from(requiredKidSet,pqPublic);
            if (keys.some(k => !k)) throw Error('Missing recipient PQ key');
            const packet = await pqCall({op:'seal',kid:_pkiKeyId,keys,plain:plainText});
            return 'E2EE3:' + encodeJsonPayload(packet);
        }
        var aesRaw = new Uint8Array(32);
        window.crypto.getRandomValues(aesRaw);
        var aesKey = await window.crypto.subtle.importKey(
            'raw',
            aesRaw,
            { name: 'AES-GCM' },
            false,
            ['encrypt', 'decrypt']
        );
        var iv = new Uint8Array(12);
        window.crypto.getRandomValues(iv);
        var cipherBuf = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: iv },
            aesKey,
            new TextEncoder().encode((plainText || '').toString())
        );

        var wrappedKeys = [];
        var kidList = Array.from(requiredKidSet);
        for (var i = 0; i < kidList.length; i++) {
            var kid = kidList[i];
            var publicKey = null;
            if (kid === _pkiKeyId) {
                publicKey = _pkiPublicKey;
            } else if (livePublic.has(kid)) {
                publicKey = await importPublicKeyFromJwk(livePublic.get(kid));
            } else {
                publicKey = await getPublicKeyForKid(kid);
            }
            if (!publicKey) throw Error('Missing recipient public key');
            var wrapped = await window.crypto.subtle.encrypt(
                { name: 'RSA-OAEP' },
                publicKey,
                aesRaw
            );
            wrappedKeys.push({
                kid: kid,
                ek: base64UrlEncode(new Uint8Array(wrapped))
            });
        }

        if (wrappedKeys.length === 0) {
            throw new Error('Unable to encrypt for recipients.');
        }

        var envelope = {
            v: 2,
            alg: 'RSA-OAEP-256/A256GCM',
            kid: _pkiKeyId,
            iv: base64UrlEncode(iv),
            ct: base64UrlEncode(new Uint8Array(cipherBuf)),
            keys: wrappedKeys,
            ts: Date.now(),
            spk: _pkiPublicJwk,
            saliases: getSelfAliases(),
            idKid: _identityKeyId,
            idPub: _identityPublicJwk,
            spkSig: _signedPrekeySignature,
            spkSigAlg: SIGNED_PREKEY_ALG
        };

        return ENVELOPE_V2_PREFIX + encodeJsonPayload(envelope);
    }

    async function decryptMessageV2(message) {
        var envelope = parseEnvelopeV2(message);
        if (!envelope) return message;

        if (!_pkiReady || !_pkiPrivateKey || !_pkiKeyId) {
            throw new Error('Missing login key.');
        }

        if (envelope.spk && envelope.kid) {
            await ingestPublicBundle({
                kid: envelope.kid,
                pub: envelope.spk,
                aliases: envelope.saliases || [],
                idKid: envelope.idKid || '',
                idPub: envelope.idPub || null,
                spkSig: envelope.spkSig || '',
                sigAlg: envelope.spkSigAlg || ''
            }, envelope.saliases || []);
        }

        var wrappedEntry = null;
        var unwrapPrivateKey = null;
        for (var i = 0; i < envelope.keys.length; i++) {
            var candidate = envelope.keys[i];
            var candidateKid = (candidate && candidate.kid ? String(candidate.kid) : '');
            if (!candidateKid) continue;
            if (candidateKid === _pkiKeyId && _pkiPrivateKey) {
                wrappedEntry = candidate;
                unwrapPrivateKey = _pkiPrivateKey;
                break;
            }
            if (_pkiLegacyByKid[candidateKid] && _pkiLegacyByKid[candidateKid].privateKey) {
                wrappedEntry = candidate;
                unwrapPrivateKey = _pkiLegacyByKid[candidateKid].privateKey;
                break;
            }
        }
        if (!wrappedEntry || !wrappedEntry.ek) {
            throw new Error('No key for this device.');
        }
        if (!unwrapPrivateKey) {
            throw new Error('No private key available for this device.');
        }

        var wrappedBytes = base64UrlDecode(wrappedEntry.ek);
        var aesRawBuf = await window.crypto.subtle.decrypt(
            { name: 'RSA-OAEP' },
            unwrapPrivateKey,
            wrappedBytes
        );
        var aesKey = await window.crypto.subtle.importKey(
            'raw',
            aesRawBuf,
            { name: 'AES-GCM' },
            false,
            ['decrypt']
        );
        var iv = base64UrlDecode(envelope.iv);
        var ct = base64UrlDecode(envelope.ct);
        var plainBuf = await window.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: iv },
            aesKey,
            ct
        );
        return new TextDecoder().decode(plainBuf);
    }

    async function encryptMessage(plainText, recipientHint, chatId) {
        if (pqRequired() && (!_enabled || _keyMode !== KEY_MODE_LOGIN)) throw Error('PQ login encryption required');
        if (!_enabled) return plainText;
        if (_keyMode === KEY_MODE_LOGIN) {
            await tryLoadLoginKey(false);
            return encryptMessageV2(plainText, recipientHint || 'ALL', chatId);
        }
        return encryptMessageV1(plainText);
    }

    async function decryptMessage(message) {
        if (!isEncryptedMessage(message)) return message;
        if (_keyMode === KEY_MODE_LOGIN) {
            await tryLoadLoginKey(false);
        }
        const source = normalizeEnvelopeSource(message,'E2EE3:');
        if (source && source.startsWith('E2EE3:')) {
            const packet = decodeJsonPayload(source.slice(6));
            const keys = pqPublic(packet.body.kid);
            if (!keys || !_pkiReady) throw Error('Missing PQ sender or login key');
            const kid = [_pkiKeyId,...Object.keys(_pkiLegacyByKid || {})].find(k => packet.body.wraps.some(w => w.kid === k));
            if (!kid) throw Error('No matching PQ recipient');
            if (pqSelf && kid === pqSelf.keys.kid) return pqCall({op:'open',kid,keys,packet});
            const generation = pqGeneration;
            const seed = await pqSeed(kid,_lastLoginSeed,false);
            try {
                if (generation !== pqGeneration) throw Error('Login changed');
                return pqCall({op:'open',seed,kid,keys,packet});
            } finally {
                seed.fill(0);
            }
        }
        if (parseEnvelopeV2(message)) {
            return decryptMessageV2(message);
        }
        return decryptMessageV1(message);
    }

    function getRenderableText(message) {
        var entry = _decryptCache.get(message);
        if (entry && entry.status === 'ok') return entry.text;
        if (entry && entry.status === 'error') return entry.text || '[Encrypted message: wrong key]';
        if (entry && entry.status === 'pending') return '[Decrypting message...]';
        if (!isEncryptedMessage(message)) return message;

        if (_keyMode === KEY_MODE_LOGIN && !_pkiReady) {
            // Login key load can race initial render after reload; show a transient
            // loading state instead of a hard failure, and trigger load if needed.
            if (!_loginLoadPromise) {
                tryLoadLoginKey(false).catch(function () {
                    // best effort; getRenderableText is display-only
                });
            }
            return '[Encrypted message: syncing chat keys...]';
        }
        if (_keyMode !== KEY_MODE_LOGIN && !_hasManualKey) {
            return '[Encrypted message: set E2EE key]';
        }

        const pending = { status: 'pending', text: '' };
        _decryptCache.set(message, pending);
        decryptMessage(message).then(function (plain) {
            if (_decryptCache.get(message) !== pending) return;
            _decryptCache.set(message, { status: 'ok', text: plain });
            scheduleCacheUpdate();
        }).catch(function (error) {
            if (_decryptCache.get(message) !== pending) return;
            var parsedV2 = parseEnvelopeV2(message);
            var text = '[Encrypted message: wrong key]';
            if (parsedV2 && error && /No key for this device/i.test(String(error.message || error))) {
                text = (_keyMode === KEY_MODE_LOGIN)
                    ? '[Encrypted message: syncing chat keys...]'
                    : '[Encrypted message: no key for this device]';
            }
            _decryptCache.set(message, { status: 'error', text: text });
            scheduleCacheUpdate();
        });

        return '[Decrypting message...]';
    }

    function consumeControlMessage(message, context) {
        if (typeof message !== 'string') return false;

        if (message.startsWith(CONTROL_PUBKEY_PREFIX)) {
            var encoded = message.substring(CONTROL_PUBKEY_PREFIX.length);
            if (!encoded) return true;
            try {
                var payload = decodeJsonPayload(encoded);
                var fallback = [];
                if (context && context.from) fallback.push(context.from);
                if (payload && payload.aliases && Array.isArray(payload.aliases)) {
                    payload.aliases.forEach(function (a) { fallback.push(a); });
                }
                ingestPublicBundle(payload, fallback).catch(function () {
                    // ignore malformed or unverifiable signed bundles
                });
            } catch (e) {
                // ignore malformed control payload
            }
            return true;
        }

        if (message.startsWith(CONTROL_KEYREQ_PREFIX)) {
            var requester = context && context.from ? normalizeAlias(context.from) : '';
            if (requester && !_pkiReady && _keyMode === KEY_MODE_LOGIN) {
                tryLoadLoginKey(false).catch(function () {
                    // best effort
                });
            }
            if (requester && _pkiReady) {
                maybeAnnouncePublicKey(requester);
            }
            return true;
        }

        return false;
    }

    loadEnabledState();
    loadKeyModeState();
    loadPublicDirectoryState();
    loadTrustState();
    normalizeTrustState();
    rebuildAliasIndex();

    window.addEventListener('loginStateChanged', function (event) {
        if (event && event.detail && event.detail.loggedIn === false) {
            resetPqWorker('Logged out');
            if (_keyMode === KEY_MODE_LOGIN) {
                clearLoadedState();
                notifyStateChanged();
            }
            return;
        }
        if (_keyMode !== KEY_MODE_LOGIN) return;
        tryLoadLoginKey(true).catch(function () {
            // best effort
        });
    });

    window.addEventListener('wsFullySubscribed', function () {
        if (_keyMode !== KEY_MODE_LOGIN) return;
        // The server keeps bundles per socket. The previous socket's cooldown cannot apply here.
        _lastAnnounceAt = 0;
        tryLoadLoginKey(false).then(function () {
            maybeAnnouncePublicKey('ALL');
        }).catch(function () {
            // best effort
        });
    });

    if (_keyMode === KEY_MODE_LOGIN) {
        setTimeout(function () {
            tryLoadLoginKey(false).catch(function () {
                // best effort
            });
        }, 0);
    }

    function getDebugState() {
        var loginSeedInfo = null;
        var peers = getKnownPeers();
        try {
            var rawSeedInfo = getLoginSeed();
            if (rawSeedInfo && rawSeedInfo.seed) {
                loginSeedInfo = {
                    available: true,
                    source: (rawSeedInfo.source || '').toString(),
                    username: (rawSeedInfo.username || '').toString(),
                    fingerprint: toSeedFingerprint(rawSeedInfo.seed)
                };
            } else {
                loginSeedInfo = { available: false };
            }
        } catch (e) {
            loginSeedInfo = { available: false, error: String((e && e.message) || e || 'unknown') };
        }

        return {
            enabled: _enabled,
            keyMode: _keyMode,
            keyOrigin: _keyOrigin,
            pkiReady: _pkiReady,
            pkiKeyId: _pkiKeyId || '',
            pkiCreatedAt: Number(_pkiCreatedAt || 0) || 0,
            legacyKeyCount: Object.keys(_pkiLegacyByKid || {}).length,
            identityReady: !!(_identityPublicKey && _identityPrivateKey && _identityKeyId),
            identityKeyId: _identityKeyId || '',
            signedPrekeyReady: !!_signedPrekeySignature,
            signedPrekeyAlg: _signedPrekeySignature ? SIGNED_PREKEY_ALG : '',
            hasManualKey: _hasManualKey,
            hasPublicKey: !!_pkiPublicKey,
            hasPrivateKey: !!_pkiPrivateKey,
            knownPeerCount: peers.length,
            verifiedPeerCount: peers.filter(function (peer) { return !!(peer && peer.isVerified); }).length,
            verificationPendingCount: peers.filter(function (peer) { return !!(peer && !peer.isVerified); }).length,
            trustWarningCount: getUnackedTrustWarnings().length,
            trustWarnings: getTrustWarnings(),
            loginSeed: loginSeedInfo
        };
    }

    window.ChatE2EE = {
        isEnabled: isEnabled,
        setEnabled: setEnabled,
        hasPassphrase: hasPassphrase,
        getKeyMode: getKeyMode,
        useLoginKey: useLoginKey,
        rotateLoginKey: rotateLoginKey,
        tryLoadLoginKey: tryLoadLoginKey,
        maybeAnnouncePublicKey: maybeAnnouncePublicKey,
        consumeControlMessage: consumeControlMessage,
        setPassphrase: setPassphrase,
        clearPassphrase: clearPassphrase,
        isEncryptedMessage: isEncryptedMessage,
        encryptMessage: encryptMessage,
        decryptMessage: decryptMessage,
        getRenderableText: getRenderableText,
        renderStatus: function (cipher) { return _decryptCache.get(cipher)?.status; },
        hasCryptoSupport: hasCryptoSupport,
        getDebugState: getDebugState,
        verifyPublicBundleSignature: verifySignedPrekeyPayload,
        getKnownPeers: getKnownPeers,
        getTrustWarnings: getTrustWarnings,
        acknowledgeAllTrustWarnings: acknowledgeAllTrustWarnings,
        trustCurrentKey: trustCurrentKey,
        verifyCurrentKey: verifyCurrentKey
    };
})();
