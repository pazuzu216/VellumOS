/**
 * Brotli compression and TAR archive utilities for File Manager.
 * Uses local brotli-helper.js WASM (primary), CDN fallback on demand.
 */
(function() {
    'use strict';

    var _cdnBrotli = null;
    var _cdnLoading = null;
    var _scriptURL = typeof document !== 'undefined' && document.currentScript && document.currentScript.src;
    var _compressWorker = null;
    var _compressQueue = [];
    var _compressActive = null;
    var _compressBytes = 0;
    var _compressId = 0;
    var _compressIdleTimer = null;

    function stopCompressWorker() {
        clearTimeout(_compressIdleTimer);
        _compressIdleTimer = null;
        if (_compressWorker) _compressWorker.terminate();
        _compressWorker = null;
    }

    function failCompression(error) {
        stopCompressWorker();
        var jobs = _compressQueue.splice(0);
        if (_compressActive) jobs.unshift(_compressActive);
        _compressActive = null;
        _compressBytes = 0;
        jobs.forEach(function(job) {
            clearTimeout(job.timer);
            job.reject(error);
        });
    }

    function pumpCompression() {
        if (_compressActive || !_compressQueue.length) return;
        clearTimeout(_compressIdleTimer);
        try {
            if (!_compressWorker) {
                var base = _scriptURL || new URL('js/modules/brotli-tar.js', document.baseURI).href;
                var url = new URL('../workers/brotli-worker.js', base);
                var build = window.VELLUM_BUILD;
                var hash = build && build.assets && build.assets['js/workers/brotli-worker.js'];
                if (hash) url.searchParams.set('v', hash.slice(0, 12));
                var worker = _compressWorker = new Worker(url.href);
                worker.onmessage = function(event) {
                    if (_compressWorker !== worker) return;
                    var job = _compressActive;
                    var message = event.data || {};
                    if (!job || message.id !== job.id) {
                        failCompression(new Error('Brotli worker returned an invalid job'));
                        return;
                    }
                    clearTimeout(job.timer);
                    _compressActive = null;
                    _compressBytes -= job.bytes;
                    if (message.error) job.reject(new Error(message.error));
                    else if (message.result instanceof Uint8Array) job.resolve(message.result);
                    else job.reject(new Error('Brotli worker returned invalid data'));
                    if (_compressQueue.length) pumpCompression();
                    else _compressIdleTimer = setTimeout(stopCompressWorker, 15000);
                };
                worker.onerror = function() {
                    if (_compressWorker === worker) failCompression(new Error('Brotli worker failed'));
                };
                worker.onmessageerror = worker.onerror;
            }
            _compressActive = _compressQueue.shift();
            var data = _compressActive.data;
            _compressWorker.postMessage({ id: _compressActive.id, data: data }, [data.buffer]);
            _compressActive.data = null;
        } catch (error) {
            failCompression(error);
        }
    }

    function compressInWorker(data) {
        return new Promise(function(resolve, reject) {
            // Bound waiting input without introducing a new per-file size limit.
            // A single large export can run alone; never block the desktop as fallback.
            if (_compressQueue.length + (_compressActive ? 1 : 0) >= 16 ||
                (_compressActive && _compressBytes + data.byteLength > 64 * 1024 * 1024)) {
                reject(new Error('Brotli compression queue limit exceeded'));
                return;
            }
            var job = { id: ++_compressId, data: data.slice(), bytes: data.byteLength,
                resolve: resolve, reject: reject, timer: null };
            job.timer = setTimeout(function() {
                failCompression(new Error('Brotli compression timed out'));
            }, 120000);
            _compressQueue.push(job);
            _compressBytes += job.bytes;
            pumpCompression();
        });
    }

    // Try local brotli-helper.js first, then CDN fallback
    async function ensureBrotli() {
        // Primary: local brotli-helper.js WASM (already loaded via brotli_wasm.js)
        if (window.brotliAvailable && window.brotliAvailable()) {
            return 'local';
        }
        // Wait for local WASM to finish loading if it's in progress
        if (window.brotliReady) {
            var ok = await window.brotliReady;
            if (ok && window.brotliAvailable()) return 'local';
        }
        // Fallback: load from CDN
        if (_cdnBrotli) return 'cdn';
        if (_cdnLoading) { await _cdnLoading; return 'cdn'; }
        _cdnLoading = (async function() {
            var urls = [
                'https://esm.sh/brotli-wasm@3.0.1',
                'https://cdn.jsdelivr.net/npm/brotli-wasm@3.0.1/+esm'
            ];
            for (var i = 0; i < urls.length; i++) {
                try {
                    var mod = await import(urls[i]);
                    _cdnBrotli = await mod.default;
                    return;
                } catch (e) {
                    if (i === urls.length - 1) {
                        _cdnLoading = null;
                        throw new Error('Failed to load Brotli library. Check your internet connection.');
                    }
                }
            }
        })();
        await _cdnLoading;
        return 'cdn';
    }

    // ========================
    // BROTLI COMPRESS/DECOMPRESS
    // ========================

    async function compress(data) {
        if (!(data instanceof Uint8Array)) data = new Uint8Array(data);
        return compressInWorker(data);
    }

    async function decompress(data) {
        if (!(data instanceof Uint8Array)) data = new Uint8Array(data);
        var src = await ensureBrotli();
        if (src === 'local') return window.brotliDecompress(data);
        return _cdnBrotli.decompress(data);
    }

    // ========================
    // TAR ARCHIVE CREATE/EXTRACT
    // ========================

    // files: [{name: string, data: Uint8Array}]
    function createTar(files) {
        if (window.VellumContentSecurity) {
            files = window.VellumContentSecurity.validateArchiveEntries(files);
        }
        var totalSize = 0;
        for (var i = 0; i < files.length; i++) {
            totalSize += 512; // header
            totalSize += Math.ceil(files[i].data.length / 512) * 512; // data padded to 512
        }
        totalSize += 1024; // end-of-archive marker

        var tar = new Uint8Array(totalSize);
        var offset = 0;

        for (var i = 0; i < files.length; i++) {
            writeTarHeader(tar, offset, files[i].name, files[i].data.length);
            offset += 512;
            tar.set(files[i].data, offset);
            offset += Math.ceil(files[i].data.length / 512) * 512;
        }

        return tar;
    }

    function writeTarHeader(tar, offset, name, size) {
        var header = tar.subarray(offset, offset + 512);
        var enc = new TextEncoder();

        // name (0, 100)
        var nameBytes = enc.encode(name);
        header.set(nameBytes.subarray(0, Math.min(nameBytes.length, 100)), 0);

        // mode (100, 8)
        header.set(enc.encode('0000644\0'), 100);

        // uid (108, 8)
        header.set(enc.encode('0001000\0'), 108);

        // gid (116, 8)
        header.set(enc.encode('0001000\0'), 116);

        // size (124, 12) - octal
        header.set(enc.encode(padStart(size.toString(8), 11, '0') + '\0'), 124);

        // mtime (136, 12) - current time in octal
        var mtime = Math.floor(Date.now() / 1000).toString(8);
        header.set(enc.encode(padStart(mtime, 11, '0') + '\0'), 136);

        // checksum placeholder (148, 8) - filled with spaces for calculation
        header.set(enc.encode('        '), 148);

        // typeflag (156, 1) - '0' = regular file
        header[156] = 0x30;

        // magic (257, 6)
        header.set(enc.encode('ustar\0'), 257);

        // version (263, 2)
        header.set(enc.encode('00'), 263);

        // Calculate checksum (sum of all header bytes, treating checksum field as spaces)
        var checksum = 0;
        for (var i = 0; i < 512; i++) checksum += header[i];
        header.set(enc.encode(padStart(checksum.toString(8), 6, '0') + '\0 '), 148);
    }

    function extractTar(tarData) {
        if (!(tarData instanceof Uint8Array)) tarData = new Uint8Array(tarData);
        var files = [];
        var offset = 0;
        var dec = new TextDecoder();
        var totalBytes = 0;
        var maxFiles = 4096;
        var maxFileBytes = 256 * 1024 * 1024;
        var maxTotalBytes = 1024 * 1024 * 1024;

        while (offset + 512 <= tarData.length) {
            var header = tarData.subarray(offset, offset + 512);

            // Check for end-of-archive (all zeros)
            var allZero = true;
            for (var i = 0; i < 512; i++) {
                if (header[i] !== 0) { allZero = false; break; }
            }
            if (allZero) break;

            // Parse name (bytes 0-99)
            var nameEnd = 0;
            while (nameEnd < 100 && header[nameEnd] !== 0) nameEnd++;
            var name = dec.decode(header.subarray(0, nameEnd));

            // Check for prefix field (bytes 345-499) for long names
            var prefixEnd = 345;
            while (prefixEnd < 500 && header[prefixEnd] !== 0) prefixEnd++;
            if (prefixEnd > 345) {
                var prefix = dec.decode(header.subarray(345, prefixEnd));
                name = prefix + '/' + name;
            }
            if (window.VellumContentSecurity) {
                name = window.VellumContentSecurity.requireRelativePath(name);
            } else if (
                !name ||
                name.indexOf('\\') !== -1 ||
                name.charAt(0) === '/' ||
                name.split('/').some(function (part) { return !part || part === '.' || part === '..'; })
            ) {
                throw new Error('Unsafe TAR entry path: ' + name);
            }

            // Parse size (bytes 124-135, octal)
            var sizeStr = dec.decode(header.subarray(124, 136)).replace(/\0/g, '').trim();
            if (sizeStr && !/^[0-7]+$/.test(sizeStr)) {
                throw new Error('Invalid TAR entry size: ' + name);
            }
            var size = sizeStr ? parseInt(sizeStr, 8) : 0;
            if (!isFinite(size) || size < 0 || size > maxFileBytes) {
                throw new Error('TAR entry exceeds the size limit: ' + name);
            }

            var checksumStr = dec.decode(header.subarray(148, 156)).replace(/\0/g, '').trim();
            if (checksumStr && !/^[0-7]+$/.test(checksumStr)) {
                throw new Error('Invalid TAR header checksum: ' + name);
            }
            var declaredChecksum = checksumStr ? parseInt(checksumStr, 8) : 0;
            var actualChecksum = 0;
            for (var checksumIndex = 0; checksumIndex < 512; checksumIndex += 1) {
                actualChecksum += checksumIndex >= 148 && checksumIndex < 156
                    ? 0x20
                    : header[checksumIndex];
            }
            if (declaredChecksum && declaredChecksum !== actualChecksum) {
                throw new Error('TAR header checksum mismatch: ' + name);
            }

            // Parse typeflag (byte 156): '0' or \0 = regular file, '5' = directory
            var typeflag = header[156];
            if (typeflag !== 0 && typeflag !== 0x30 && typeflag !== 0x35) {
                throw new Error('Unsupported TAR entry type: ' + name);
            }

            offset += 512;
            var paddedSize = Math.ceil(size / 512) * 512;
            if (offset + paddedSize > tarData.length) {
                throw new Error('Truncated TAR entry: ' + name);
            }

            if (typeflag === 0x30 || typeflag === 0) {
                // Regular file - extract data
                var fileData = tarData.slice(offset, offset + size);
                files.push({ name: name, data: new Uint8Array(fileData) });
                totalBytes += size;
                if (files.length > maxFiles || totalBytes > maxTotalBytes) {
                    throw new Error('TAR archive exceeds extraction limits.');
                }
            }

            offset += paddedSize;
        }

        return window.VellumContentSecurity
            ? window.VellumContentSecurity.validateArchiveEntries(files)
            : files;
    }

    // ========================
    // COMBINED OPERATIONS
    // ========================

    async function compressTarBr(files) {
        var tarData = createTar(files);
        return await compress(tarData);
    }

    async function decompressTarBr(data) {
        var tarData = await decompress(data);
        return extractTar(tarData);
    }

    // ========================
    // BASE64 HELPERS
    // ========================

    function base64ToUint8Array(base64) {
        if (base64.indexOf(',') !== -1) base64 = base64.split(',')[1];
        var binary = atob(base64);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }

    function uint8ArrayToBase64(bytes) {
        // Process in chunks to avoid call stack size limits
        var chunkSize = 8192;
        var parts = [];
        for (var i = 0; i < bytes.length; i += chunkSize) {
            var chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
            parts.push(String.fromCharCode.apply(null, chunk));
        }
        return btoa(parts.join(''));
    }

    function padStart(str, len, ch) {
        while (str.length < len) str = ch + str;
        return str;
    }

    // ========================
    // PUBLIC API
    // ========================

    window.brotliTar = {
        ensureBrotli: ensureBrotli,
        compress: compress,
        decompress: decompress,
        createTar: createTar,
        extractTar: extractTar,
        compressTarBr: compressTarBr,
        decompressTarBr: decompressTarBr,
        base64ToUint8Array: base64ToUint8Array,
        uint8ArrayToBase64: uint8ArrayToBase64
    };
})();
