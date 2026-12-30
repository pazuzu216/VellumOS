/**
 * vault-crypto.js — All crypto primitives for the vault system.
 * Uses Web Crypto API (AES-256-GCM) + argon2-loader for KDF.
 *
 * Exposes window.vaultCrypto:
 *   deriveKEK(password, salt, params) → Promise<CryptoKey>
 *   generateRawKey()    → Uint8Array(32)
 *   generateIV()        → Uint8Array(12)
 *   generateSalt()      → Uint8Array(16)
 *   wrapKey(raw, wrappingKey) → Promise<{wrapped, iv}>
 *   unwrapKey(wrapped, wrappingKey, iv) → Promise<Uint8Array>
 *   encrypt(data, keyBytes) → Promise<{ciphertext, iv}>
 *   decrypt(ciphertext, keyBytes, iv) → Promise<Uint8Array>
 *   sha256(data) → Promise<string>
 *   zeroKey(uint8Array) — best-effort memory clearing
 */
(function () {
    'use strict';

    var ALGO = 'AES-GCM';
    var KEY_LENGTH = 256;
    var IV_LENGTH = 12;   // 96-bit nonce for AES-GCM
    var SALT_LENGTH = 16;
    var KEY_BYTES = 32;

    function getCryptoApi() {
        var api = (typeof window !== 'undefined' && window.crypto)
            || (typeof self !== 'undefined' && self.crypto)
            || (typeof globalThis !== 'undefined' && globalThis.crypto)
            || null;
        if (!api || typeof api.getRandomValues !== 'function') {
            throw new Error(buildCryptoErrorMessage('Web Crypto API unavailable'));
        }
        return api;
    }

    function buildCryptoErrorMessage(prefix) {
        var origin = '';
        var protocol = '';
        var secure = false;
        var hasCrypto = false;
        var hasSubtle = false;
        try {
            origin = (typeof window !== 'undefined' && window.location && window.location.origin) ? String(window.location.origin) : '';
        } catch (e) {}
        try {
            protocol = (typeof window !== 'undefined' && window.location && window.location.protocol) ? String(window.location.protocol) : '';
        } catch (e2) {}
        try {
            secure = !!(typeof window !== 'undefined' && window.isSecureContext);
        } catch (e3) {}
        try {
            hasCrypto = !!((typeof window !== 'undefined' && window.crypto)
                || (typeof self !== 'undefined' && self.crypto)
                || (typeof globalThis !== 'undefined' && globalThis.crypto));
        } catch (e4) {}
        try {
            var api = (typeof window !== 'undefined' && window.crypto)
                || (typeof self !== 'undefined' && self.crypto)
                || (typeof globalThis !== 'undefined' && globalThis.crypto)
                || null;
            hasSubtle = !!(api && api.subtle);
        } catch (e5) {}
        var parts = [
            String(prefix || 'Crypto unavailable'),
            'origin=' + (origin || '(unknown)'),
            'protocol=' + (protocol || '(unknown)'),
            'isSecureContext=' + String(secure),
            'crypto=' + String(hasCrypto),
            'subtle=' + String(hasSubtle),
            'Protected storage requires HTTPS or localhost.'
        ];
        return parts.join(' | ');
    }

    function getSubtle() {
        var api = getCryptoApi();
        if (!api.subtle || typeof api.subtle.importKey !== 'function') {
            throw new Error(buildCryptoErrorMessage('SubtleCrypto unavailable'));
        }
        return api.subtle;
    }

    /**
     * Derive a KEK (Key Encryption Key) from a password and salt.
     * Uses Argon2id if available, PBKDF2 fallback otherwise.
     * @param {string} password
     * @param {Uint8Array} salt
     * @param {Object} [params] KDF params { timeCost, memoryCost, parallelism }
     * @returns {Promise<CryptoKey>} AES-GCM CryptoKey for wrapping
     */
    function deriveKEK(password, salt, params) {
        var subtle = getSubtle();
        return window.argon2Hash(password, salt, params).then(function (rawBytes) {
            return subtle.importKey(
                'raw', rawBytes, { name: ALGO }, false, ['encrypt', 'decrypt']
            );
        });
    }

    /**
     * Generate a random 32-byte key (for VMK or DEK).
     * @returns {Uint8Array}
     */
    function generateRawKey() {
        return getCryptoApi().getRandomValues(new Uint8Array(KEY_BYTES));
    }

    /**
     * Generate a random 12-byte IV for AES-GCM.
     * @returns {Uint8Array}
     */
    function generateIV() {
        return getCryptoApi().getRandomValues(new Uint8Array(IV_LENGTH));
    }

    /**
     * Generate a random 16-byte salt for KDF.
     * @returns {Uint8Array}
     */
    function generateSalt() {
        return getCryptoApi().getRandomValues(new Uint8Array(SALT_LENGTH));
    }

    /**
     * Wrap (encrypt) a raw key using a wrapping CryptoKey.
     * @param {Uint8Array} rawBytes  32-byte key to wrap
     * @param {CryptoKey} wrappingKey  AES-GCM CryptoKey (KEK)
     * @returns {Promise<{wrapped: ArrayBuffer, iv: Uint8Array}>}
     */
    function wrapKey(rawBytes, wrappingKey) {
        var subtle = getSubtle();
        var iv = generateIV();
        return subtle.encrypt(
            { name: ALGO, iv: iv },
            wrappingKey,
            rawBytes
        ).then(function (wrapped) {
            return { wrapped: wrapped, iv: iv };
        });
    }

    /**
     * Unwrap (decrypt) a wrapped key using a wrapping CryptoKey.
     * @param {ArrayBuffer} wrapped  Wrapped key ciphertext
     * @param {CryptoKey} wrappingKey  AES-GCM CryptoKey (KEK)
     * @param {Uint8Array} iv  IV used during wrapping
     * @returns {Promise<Uint8Array>}  32-byte unwrapped key
     */
    function unwrapKey(wrapped, wrappingKey, iv) {
        var subtle = getSubtle();
        return subtle.decrypt(
            { name: ALGO, iv: iv },
            wrappingKey,
            wrapped
        ).then(function (raw) {
            return new Uint8Array(raw);
        });
    }

    /**
     * Encrypt data using a raw key (generates fresh DEK CryptoKey internally).
     * @param {Uint8Array|ArrayBuffer} data  Plaintext
     * @param {Uint8Array} keyBytes  32-byte DEK
     * @returns {Promise<{ciphertext: ArrayBuffer, iv: Uint8Array}>}
     */
    function encrypt(data, keyBytes) {
        var subtle = getSubtle();
        var iv = generateIV();
        return subtle.importKey(
            'raw', keyBytes, { name: ALGO }, false, ['encrypt']
        ).then(function (key) {
            return subtle.encrypt(
                { name: ALGO, iv: iv },
                key,
                data
            );
        }).then(function (ciphertext) {
            return { ciphertext: ciphertext, iv: iv };
        });
    }

    /**
     * Decrypt data using a raw key.
     * @param {ArrayBuffer} ciphertext
     * @param {Uint8Array} keyBytes  32-byte DEK
     * @param {Uint8Array} iv
     * @returns {Promise<Uint8Array>}
     */
    function decrypt(ciphertext, keyBytes, iv) {
        var subtle = getSubtle();
        return subtle.importKey(
            'raw', keyBytes, { name: ALGO }, false, ['decrypt']
        ).then(function (key) {
            return subtle.decrypt(
                { name: ALGO, iv: iv },
                key,
                ciphertext
            );
        }).then(function (plain) {
            return new Uint8Array(plain);
        });
    }

    /**
     * Compute SHA-256 hex digest of data.
     * @param {Uint8Array|ArrayBuffer|string} data
     * @returns {Promise<string>}  hex digest
     */
    function sha256(data) {
        var subtle = getSubtle();
        var bytes;
        if (typeof data === 'string') {
            bytes = new TextEncoder().encode(data);
        } else if (data instanceof ArrayBuffer) {
            bytes = new Uint8Array(data);
        } else {
            bytes = data;
        }
        return subtle.digest('SHA-256', bytes).then(function (hash) {
            var arr = new Uint8Array(hash);
            var hex = '';
            for (var i = 0; i < arr.length; i++) {
                hex += ('0' + arr[i].toString(16)).slice(-2);
            }
            return hex;
        });
    }

    /**
     * Best-effort memory clearing. Not guaranteed by JS engines.
     * @param {Uint8Array} arr
     */
    function zeroKey(arr) {
        if (arr && arr.fill) {
            arr.fill(0);
        }
    }

    // --- Phase 2: Name encryption & opaque path primitives ---

    /**
     * Encrypt a file/directory name using the VMK.
     * @param {string} name  Plaintext name (UTF-8)
     * @param {Uint8Array} vmkBytes  32-byte VMK
     * @returns {Promise<{ciphertext: ArrayBuffer, iv: Uint8Array}>}
     */
    function encryptName(name, vmkBytes) {
        var plaintext = new TextEncoder().encode(name);
        return encrypt(plaintext, vmkBytes);
    }

    /**
     * Decrypt an encrypted name back to a UTF-8 string.
     * @param {ArrayBuffer} ciphertext
     * @param {Uint8Array} vmkBytes  32-byte VMK
     * @param {Uint8Array} iv
     * @returns {Promise<string>}
     */
    function decryptName(ciphertext, vmkBytes, iv) {
        return decrypt(ciphertext, vmkBytes, iv).then(function (plainBytes) {
            return new TextDecoder().decode(plainBytes);
        });
    }

    /**
     * Generate a deterministic opaque ID for a vault file.
     * SHA-256(vaultId + ':' + normalizedPath) truncated to 48 hex chars.
     * @param {string} vaultId
     * @param {string} originalPath  Full logical path (e.g. "Vaults/MyVault/file.txt")
     * @returns {Promise<string>}  48-char hex string
     */
    function generateOpaqueId(vaultId, originalPath) {
        var normalized = originalPath.replace(/\\/g, '/').replace(/\/+/g, '/');
        if (normalized.charAt(0) === '/') normalized = normalized.substring(1);
        if (normalized.length > 0 && normalized.charAt(normalized.length - 1) === '/') {
            normalized = normalized.substring(0, normalized.length - 1);
        }
        return sha256(vaultId + ':' + normalized).then(function (hex) {
            return hex.substring(0, 48);
        });
    }

    /**
     * Generate a random opaque storage path for a vault file.
     * Format: "_ev/{vaultId}/{randomHex12}"
     * @param {string} vaultId
     * @returns {string}
     */
    function generateStoragePath(vaultId) {
        var bytes = getCryptoApi().getRandomValues(new Uint8Array(12));
        var hex = '';
        for (var i = 0; i < bytes.length; i++) {
            hex += ('0' + bytes[i].toString(16)).slice(-2);
        }
        return '_ev/' + vaultId + '/' + hex;
    }

    window.vaultCrypto = {
        deriveKEK: deriveKEK,
        generateRawKey: generateRawKey,
        generateIV: generateIV,
        generateSalt: generateSalt,
        wrapKey: wrapKey,
        unwrapKey: unwrapKey,
        encrypt: encrypt,
        decrypt: decrypt,
        sha256: sha256,
        zeroKey: zeroKey,
        // Phase 2: name encryption & opaque paths
        encryptName: encryptName,
        decryptName: decryptName,
        generateOpaqueId: generateOpaqueId,
        generateStoragePath: generateStoragePath,
        buildCryptoErrorMessage: buildCryptoErrorMessage
    };
})();
