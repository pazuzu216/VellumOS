'use strict';

// Keep the existing Brotli format and quality, but never run it on the UI thread.
var ready = null;
self.onmessage = async function(event) {
    var message = event.data;
    try {
        if (!ready) {
            ready = import('../../brotli_wasm.js').then(async function(mod) {
                await mod.default();
                return mod;
            });
        }
        var mod = await ready;
        var result = mod.compress(message.data);
        self.postMessage({ id: message.id, result: result }, [result.buffer]);
    } catch (error) {
        ready = null;
        self.postMessage({ id: message.id, error: 'Brotli compression failed: ' + error.message });
    }
};
