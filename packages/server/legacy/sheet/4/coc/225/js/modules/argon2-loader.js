/**
 * argon2-loader.js — Thin wrapper around hash-wasm's Argon2id UMD.
 * Exposes:
 *   window.argon2Hash(password, salt, params) → Promise<Uint8Array>  (32 bytes)
 *   window.argon2Available() → boolean
 *   window.argon2Ready       → Promise (resolves when WASM loaded or fallback ready)
 *
 * Falls back to PBKDF2 (600 000 iterations, SHA-256) if hash-wasm is absent or fails.
 */
(function () {
    'use strict';

    var _wasmAvailable = false;
    var _ready;

    // Default KDF parameters for Argon2id
    var DEFAULT_TIME_COST = 3;
    var DEFAULT_MEMORY_COST = 65536; // 64 MB
    var DEFAULT_PARALLELISM = 1;
    var DEFAULT_HASH_LENGTH = 32;

    // PBKDF2 fallback iterations
    var PBKDF2_ITERATIONS = 600000;

    // Probe hash-wasm availability
    _ready = new Promise(function (resolve) {
        // hash-wasm UMD attaches to window.hashwasm
        if (typeof hashwasm !== 'undefined' && typeof hashwasm.argon2id === 'function') {
            // Warm up: run a tiny hash to force WASM compilation
            hashwasm.argon2id({
                password: new Uint8Array(1),
                salt: new Uint8Array(16),
                iterations: 1,
                memorySize: 64,
                parallelism: 1,
                hashLength: 32,
                outputType: 'binary'
            }).then(function () {
                _wasmAvailable = true;
                resolve();
            }).catch(function () {
                resolve(); // fallback path
            });
        } else {
            resolve(); // no hash-wasm, fallback path
        }
    });

    /**
     * Derive a 32-byte key from a password and salt.
     * @param {string|Uint8Array} password
     * @param {Uint8Array} salt  (16+ bytes)
     * @param {Object} [params]  { timeCost, memoryCost, parallelism, hashLength }
     * @returns {Promise<Uint8Array>}  32-byte derived key
     */
    function argon2Hash(password, salt, params) {
        params = params || {};
        var timeCost = params.timeCost || DEFAULT_TIME_COST;
        var memoryCost = params.memoryCost || DEFAULT_MEMORY_COST;
        var parallelism = params.parallelism || DEFAULT_PARALLELISM;
        var hashLength = params.hashLength || DEFAULT_HASH_LENGTH;

        // Encode password to Uint8Array if string
        var pwBytes;
        if (typeof password === 'string') {
            pwBytes = new TextEncoder().encode(password);
        } else {
            pwBytes = password;
        }

        if (_wasmAvailable) {
            return hashwasm.argon2id({
                password: pwBytes,
                salt: salt,
                iterations: timeCost,
                memorySize: memoryCost,
                parallelism: parallelism,
                hashLength: hashLength,
                outputType: 'binary'
            });
        }

        // PBKDF2 fallback via Web Crypto
        return crypto.subtle.importKey(
            'raw', pwBytes, 'PBKDF2', false, ['deriveBits']
        ).then(function (key) {
            return crypto.subtle.deriveBits(
                { name: 'PBKDF2', salt: salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
                key,
                hashLength * 8
            );
        }).then(function (bits) {
            return new Uint8Array(bits);
        });
    }

    function argon2Available() {
        return _wasmAvailable;
    }

    window.argon2Hash = argon2Hash;
    window.argon2Available = argon2Available;
    window.argon2Ready = _ready;
})();
