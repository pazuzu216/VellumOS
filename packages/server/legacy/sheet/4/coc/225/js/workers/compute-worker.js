// compute-worker.js — Host-managed Web Worker for CPU-intensive tasks
// Operations: hash, sort, search, transform

'use strict';

self.onmessage = function (e) {
    var msg = e.data;
    var jobId = msg.jobId;
    var operation = msg.operation;
    var data = msg.data || {};

    try {
        switch (operation) {
            case 'hash':
                doHash(jobId, data);
                return; // async — posts result itself

            case 'sort':
                var items = data.items;
                if (!Array.isArray(items)) throw new Error('items must be an array');
                var key = data.key || null;
                var desc = !!data.desc;
                var sorted = items.slice().sort(function (a, b) {
                    var va = key ? a[key] : a;
                    var vb = key ? b[key] : b;
                    if (va < vb) return desc ? 1 : -1;
                    if (va > vb) return desc ? -1 : 1;
                    return 0;
                });
                self.postMessage({ jobId: jobId, result: sorted, success: true });
                break;

            case 'search':
                var text = (data.text || '').toString();
                var query = (data.query || '').toString();
                if (!query) throw new Error('query is required');
                var lines = text.split('\n');
                var matches = [];
                var re;
                try { re = new RegExp(query, 'i'); } catch (reErr) {
                    re = null;
                }
                for (var i = 0; i < lines.length; i++) {
                    var match = re ? re.test(lines[i]) : lines[i].indexOf(query) !== -1;
                    if (match) {
                        matches.push({ line: i + 1, text: lines[i] });
                    }
                }
                self.postMessage({ jobId: jobId, result: matches, success: true });
                break;

            case 'transform':
                var input = data.input;
                var indent = data.indent || 0;
                var parsed = typeof input === 'string' ? JSON.parse(input) : input;
                var output = JSON.stringify(parsed, null, indent);
                self.postMessage({ jobId: jobId, result: output, success: true });
                break;

            default:
                throw new Error('Unknown operation: ' + operation);
        }
    } catch (err) {
        self.postMessage({ jobId: jobId, error: err.message, success: false });
    }
};

function doHash(jobId, data) {
    var input = data.input || '';
    var buf;
    if (typeof input === 'string') {
        buf = new TextEncoder().encode(input);
    } else {
        buf = input;
    }
    crypto.subtle.digest('SHA-256', buf).then(function (hashBuf) {
        var arr = new Uint8Array(hashBuf);
        var hex = '';
        for (var i = 0; i < arr.length; i++) {
            hex += ('0' + arr[i].toString(16)).slice(-2);
        }
        self.postMessage({ jobId: jobId, result: hex, success: true });
    }).catch(function (err) {
        self.postMessage({ jobId: jobId, error: err.message, success: false });
    });
}
