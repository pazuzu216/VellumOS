// brotli-helper.js — Browser-side Brotli wrapper for legacy (non-module) scripts
// Loads brotli-wasm WASM and exposes window.brotliCompress / window.brotliDecompress
// Usage: await window.brotliReady; var compressed = window.brotliCompress(uint8array);

(function() {
    var _mod = null;

    window.brotliReady = import('./brotli_wasm.js').then(function(mod) {
        _mod = mod;
        return mod.default();  // init() — fetches and compiles WASM
    }).then(function() {
        console.log('[brotli] WASM loaded OK');
        return true;
    }).catch(function(err) {
        console.warn('[brotli] WASM load failed:', err);
        return false;
    });

    window.brotliCompress = function(data) {
        if (!_mod) throw new Error('Brotli not loaded');
        return _mod.compress(data instanceof Uint8Array ? data : new Uint8Array(data));
    };

    window.brotliDecompress = function(data) {
        if (!_mod) throw new Error('Brotli not loaded');
        return _mod.decompress(data instanceof Uint8Array ? data : new Uint8Array(data));
    };

    window.brotliAvailable = function() {
        return _mod !== null;
    };
})();
