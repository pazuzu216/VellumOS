(function () {
    'use strict';

    var DOWNLOAD_SCHEMA = 'vellum-asset-download.v1';
    var DEFAULT_CHUNK_SIZE = 1024 * 1024;
    var DEFAULT_CHUNK_THRESHOLD = 2 * 1024 * 1024;
    var DEFAULT_ATTEMPTS = 4;
    var DEFAULT_TIMEOUT_MS = 60000;
    var activeDownloadIds = Object.create(null);
    var SHA256_CONSTANTS = new Uint32Array([
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5,
        0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
        0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
        0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
        0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
        0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
        0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
        0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ]);

    function trace(stage, details) {
        try {
            if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
                window.__vellumTrace.push('asset-store', stage, details || {});
            }
        } catch (e) {}
    }

    function normalizeHash(value) {
        var normalized = String(value || '').trim().toLowerCase();
        if (normalized.indexOf('sha256:') === 0) normalized = normalized.substring(7);
        if (!/^[a-f0-9]{64}$/.test(normalized)) return '';
        return 'sha256:' + normalized;
    }

    function resolveUrl(value, baseUrl) {
        if (window.VellumContentSecurity) {
            return window.VellumContentSecurity.resolveHttpUrl(
                value,
                baseUrl || window.location.href
            );
        }
        try {
            return new URL(String(value || ''), baseUrl || window.location.href).href;
        } catch (e) {
            return String(value || '').trim();
        }
    }

    function canonicalizeUrl(value) {
        var raw = resolveUrl(value);
        try {
            var parsed = new URL(raw, window.location.href);
            parsed.hash = '';
            [
                '_vellumos_manifest_ts',
                '_vellumos_cache_bust',
                '_t',
                'cb',
                'cacheBust',
                'cache_bust'
            ].forEach(function (key) {
                parsed.searchParams.delete(key);
            });
            return parsed.href;
        } catch (e) {
            return raw.replace(/#.*$/, '');
        }
    }

    function stableDownloadId(url, expectedHash) {
        var value = canonicalizeUrl(url) + '|' + String(expectedHash || '');
        var first = 2166136261;
        var second = 2246822519;
        for (var index = 0; index < value.length; index += 1) {
            var code = value.charCodeAt(index);
            first ^= code;
            first = Math.imul(first, 16777619);
            second ^= code + index;
            second = Math.imul(second, 3266489917);
        }
        return 'asset-' +
            (first >>> 0).toString(16).padStart(8, '0') +
            (second >>> 0).toString(16).padStart(8, '0');
    }

    function getContentStore() {
        var vfs = window.virtualFS;
        var store = vfs && vfs.contentStore;
        if (!store && vfs && vfs.raw) store = vfs.raw.contentStore;
        if (
            !store ||
            typeof store.get !== 'function' ||
            typeof store.put !== 'function' ||
            typeof store.getDownload !== 'function' ||
            typeof store.putDownload !== 'function' ||
            typeof store.putChunk !== 'function' ||
            typeof store.getChunks !== 'function' ||
            typeof store.clearDownload !== 'function'
        ) {
            throw new Error('Vellum content store is unavailable.');
        }
        return store;
    }

    function asBlob(value, mimeType) {
        var type = String(mimeType || 'application/octet-stream');
        if (value instanceof Blob) {
            return value.type ? value : value.slice(0, value.size, type);
        }
        return new Blob([value == null ? new Uint8Array(0) : value], { type: type });
    }

    function headerValue(response, name) {
        try {
            return String(response && response.headers && response.headers.get(name) || '').trim();
        } catch (e) {
            return '';
        }
    }

    function parseContentRange(value) {
        var match = String(value || '').match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
        if (!match) return null;
        var start = Number(match[1]);
        var end = Number(match[2]);
        var total = match[3] === '*' ? 0 : Number(match[3]);
        if (!isFinite(start) || !isFinite(end) || start < 0 || end < start) return null;
        if (total && end >= total) return null;
        return { start: start, end: end, total: total };
    }

    function inferMimeType(url, response, fallback) {
        var fromHeader = headerValue(response, 'content-type').split(';')[0].trim();
        if (window.VellumContentSecurity) {
            return window.VellumContentSecurity.resolveDownloadMimeType(
                url,
                fromHeader,
                fallback
            );
        }
        if (fromHeader) return fromHeader;
        if (fallback) return String(fallback);
        var path = String(url || '').split(/[?#]/, 1)[0].toLowerCase();
        var extension = path.indexOf('.') >= 0 ? path.split('.').pop() : '';
        return ({
            png: 'image/png',
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            gif: 'image/gif',
            webp: 'image/webp',
            avif: 'image/avif',
            ico: 'image/x-icon',
            mp3: 'audio/mpeg',
            wav: 'audio/wav',
            ogg: 'audio/ogg',
            m4a: 'audio/mp4',
            mp4: 'video/mp4',
            webm: 'video/webm',
            woff: 'font/woff',
            woff2: 'font/woff2',
            ttf: 'font/ttf',
            json: 'application/json',
            js: 'application/javascript',
            css: 'text/css',
            html: 'text/html'
        })[extension] || 'application/octet-stream';
    }

    function shouldRetryStatus(status) {
        return !status || status === 408 || status === 425 || status === 429 || status >= 500;
    }

    function delay(ms) {
        return new Promise(function (resolve) {
            setTimeout(resolve, Math.max(0, Number(ms) || 0));
        });
    }

    async function fetchBytes(url, requestOptions, downloadOptions) {
        var request = requestOptions || {};
        var opts = downloadOptions || {};
        var attempts = Math.max(1, Number(opts.attempts) || DEFAULT_ATTEMPTS);
        var timeoutMs = Math.max(1000, Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS);
        var lastError = null;

        for (var attempt = 0; attempt < attempts; attempt += 1) {
            var controller = typeof AbortController === 'function' ? new AbortController() : null;
            var timeoutId = null;
            try {
                var init = {
                    method: 'GET',
                    mode: 'cors',
                    cache: 'no-store',
                    credentials: 'same-origin',
                    headers: Object.assign({}, request.headers || {})
                };
                if (controller) init.signal = controller.signal;
                var task = Promise.resolve().then(async function () {
                    var response = await fetch(url, init);
                    var buffer = await response.arrayBuffer();
                    if (!response.ok) {
                        var error = new Error('Asset request failed with HTTP ' + response.status);
                        error.httpStatus = Number(response.status) || 0;
                        throw error;
                    }
                    return {
                        response: response,
                        bytes: new Uint8Array(buffer)
                    };
                });
                var timeout = new Promise(function (_resolve, reject) {
                    timeoutId = setTimeout(function () {
                        if (controller) controller.abort();
                        reject(new Error('Asset request timed out after ' + timeoutMs + 'ms'));
                    }, timeoutMs);
                });
                return await Promise.race([task, timeout]);
            } catch (error) {
                lastError = error;
                var status = Number(error && error.httpStatus || 0);
                if (!shouldRetryStatus(status)) throw error;
            } finally {
                if (timeoutId !== null) clearTimeout(timeoutId);
            }
            if (attempt + 1 < attempts) {
                await delay(180 * Math.pow(2, attempt));
            }
        }
        throw lastError || new Error('Asset request failed.');
    }

    function rotateRight(value, count) {
        return (value >>> count) | (value << (32 - count));
    }

    function IncrementalSha256() {
        this.state = new Uint32Array([
            0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
            0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
        ]);
        this.buffer = new Uint8Array(64);
        this.bufferLength = 0;
        this.bytesHashed = 0;
        this.finished = false;
        this.words = new Uint32Array(64);
    }

    IncrementalSha256.prototype.processBlock = function (bytes, offset) {
        var words = this.words;
        for (var index = 0; index < 16; index += 1) {
            var wordOffset = offset + index * 4;
            words[index] = (
                (bytes[wordOffset] << 24) |
                (bytes[wordOffset + 1] << 16) |
                (bytes[wordOffset + 2] << 8) |
                bytes[wordOffset + 3]
            ) >>> 0;
        }
        for (var expanded = 16; expanded < 64; expanded += 1) {
            var previous15 = words[expanded - 15];
            var previous2 = words[expanded - 2];
            var sigma0 = rotateRight(previous15, 7) ^ rotateRight(previous15, 18) ^ (previous15 >>> 3);
            var sigma1 = rotateRight(previous2, 17) ^ rotateRight(previous2, 19) ^ (previous2 >>> 10);
            words[expanded] = (
                words[expanded - 16] + sigma0 + words[expanded - 7] + sigma1
            ) >>> 0;
        }

        var a = this.state[0];
        var b = this.state[1];
        var c = this.state[2];
        var d = this.state[3];
        var e = this.state[4];
        var f = this.state[5];
        var g = this.state[6];
        var h = this.state[7];
        for (var round = 0; round < 64; round += 1) {
            var upperSigma1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
            var choose = (e & f) ^ ((~e) & g);
            var temp1 = (h + upperSigma1 + choose + SHA256_CONSTANTS[round] + words[round]) >>> 0;
            var upperSigma0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
            var majority = (a & b) ^ (a & c) ^ (b & c);
            var temp2 = (upperSigma0 + majority) >>> 0;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }
        this.state[0] = (this.state[0] + a) >>> 0;
        this.state[1] = (this.state[1] + b) >>> 0;
        this.state[2] = (this.state[2] + c) >>> 0;
        this.state[3] = (this.state[3] + d) >>> 0;
        this.state[4] = (this.state[4] + e) >>> 0;
        this.state[5] = (this.state[5] + f) >>> 0;
        this.state[6] = (this.state[6] + g) >>> 0;
        this.state[7] = (this.state[7] + h) >>> 0;
    };

    IncrementalSha256.prototype.update = function (input) {
        if (this.finished) throw new Error('SHA-256 digest is already finalized.');
        var bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
        this.bytesHashed += bytes.length;
        var offset = 0;
        if (this.bufferLength > 0) {
            var needed = 64 - this.bufferLength;
            var copied = Math.min(needed, bytes.length);
            this.buffer.set(bytes.subarray(0, copied), this.bufferLength);
            this.bufferLength += copied;
            offset += copied;
            if (this.bufferLength === 64) {
                this.processBlock(this.buffer, 0);
                this.bufferLength = 0;
            }
        }
        while (offset + 64 <= bytes.length) {
            this.processBlock(bytes, offset);
            offset += 64;
        }
        if (offset < bytes.length) {
            this.buffer.set(bytes.subarray(offset), 0);
            this.bufferLength = bytes.length - offset;
        }
        return this;
    };

    IncrementalSha256.prototype.digestHex = function () {
        if (this.finished) throw new Error('SHA-256 digest is already finalized.');
        this.finished = true;
        var bitLength = this.bytesHashed * 8;
        var finalLength = this.bufferLength < 56 ? 64 : 128;
        var finalBytes = new Uint8Array(finalLength);
        finalBytes.set(this.buffer.subarray(0, this.bufferLength), 0);
        finalBytes[this.bufferLength] = 0x80;
        var view = new DataView(finalBytes.buffer);
        view.setUint32(finalLength - 8, Math.floor(bitLength / 0x100000000), false);
        view.setUint32(finalLength - 4, bitLength >>> 0, false);
        for (var offset = 0; offset < finalLength; offset += 64) {
            this.processBlock(finalBytes, offset);
        }
        var hex = '';
        for (var index = 0; index < this.state.length; index += 1) {
            hex += this.state[index].toString(16).padStart(8, '0');
        }
        return hex;
    };

    async function computeBlobSha256(blob, chunkRecords) {
        var digest = new IncrementalSha256();
        if (Array.isArray(chunkRecords) && chunkRecords.length > 0) {
            for (var index = 0; index < chunkRecords.length; index += 1) {
                var chunkBlob = asBlob(chunkRecords[index].data, blob.type);
                digest.update(new Uint8Array(await chunkBlob.arrayBuffer()));
            }
            return 'sha256:' + digest.digestHex();
        }
        var sliceSize = DEFAULT_CHUNK_SIZE;
        for (var offset = 0; offset < blob.size; offset += sliceSize) {
            var slice = blob.slice(offset, Math.min(blob.size, offset + sliceSize));
            digest.update(new Uint8Array(await slice.arrayBuffer()));
        }
        return 'sha256:' + digest.digestHex();
    }

    function notifyProgress(options, details) {
        var opts = options || {};
        if (typeof opts.onProgress !== 'function') return;
        try {
            opts.onProgress(Object.assign({}, details));
        } catch (e) {}
    }

    function contentResult(record, url, expectedHash, details) {
        var input = details || {};
        var hash = normalizeHash(record && record.hash || expectedHash);
        var mimeType = String(record && record.mimeType || input.mimeType || 'application/octet-stream');
        var blob = asBlob(record && record.data, mimeType);
        return {
            url: url,
            hash: hash,
            sha256: hash,
            size: Number(record && record.size || blob.size || 0),
            mimeType: mimeType,
            blob: blob,
            reused: !!input.reused,
            resumed: !!input.resumed,
            deduplicated: !!input.deduplicated,
            rangeSupported: !!input.rangeSupported,
            chunkCount: Number(input.chunkCount || 0)
        };
    }

    async function commitWholeDownload(url, bytes, response, expectedHash, expectedSize, options) {
        var opts = options || {};
        var store = getContentStore();
        var mimeType = inferMimeType(url, response, opts.mimeType);
        if (window.VellumContentSecurity) {
            window.VellumContentSecurity.assertMimeBytes(url, mimeType, bytes);
        }
        var blob = new Blob([bytes], { type: mimeType });
        if (blob.size <= 0) throw new Error('Downloaded asset is empty.');
        if (expectedSize > 0 && blob.size !== expectedSize) {
            throw new Error('Asset size mismatch: expected ' + expectedSize + ', received ' + blob.size);
        }
        var actualHash = await computeBlobSha256(blob);
        if (expectedHash && actualHash !== expectedHash) {
            var mismatch = new Error('Asset integrity mismatch for ' + url);
            mismatch.code = 'ASSET_INTEGRITY_MISMATCH';
            throw mismatch;
        }
        var stored = await store.put(actualHash, blob, mimeType, {
            owner: opts.owner || ''
        });
        notifyProgress(opts, {
            phase: 'complete',
            loaded: blob.size,
            total: blob.size,
            hash: actualHash
        });
        trace('download-complete', {
            url: canonicalizeUrl(url),
            hash: actualHash,
            size: blob.size,
            rangeSupported: false,
            deduplicated: stored && stored.created === false
        });
        return contentResult(stored, url, actualHash, {
            mimeType: mimeType,
            deduplicated: stored && stored.created === false
        });
    }

    function completedChunkIndexes(chunks, totalSize, chunkSize) {
        var indexes = [];
        (Array.isArray(chunks) ? chunks : []).forEach(function (chunk) {
            var index = Math.max(0, Math.floor(Number(chunk && chunk.index) || 0));
            var start = index * chunkSize;
            var end = Math.min(totalSize - 1, start + chunkSize - 1);
            var expectedLength = end - start + 1;
            if (
                Number(chunk && chunk.start) === start &&
                Number(chunk && chunk.end) === end &&
                Number(chunk && chunk.size) === expectedLength &&
                chunk.data != null &&
                indexes.indexOf(index) === -1
            ) {
                indexes.push(index);
            }
        });
        indexes.sort(function (a, b) { return a - b; });
        return indexes;
    }

    function journalMatches(journal, details) {
        var hasStableIdentity = !!(
            details.expectedHash ||
            (journal && journal.etag && details.etag) ||
            (journal && journal.lastModified && details.lastModified)
        );
        return !!(
            hasStableIdentity &&
            journal &&
            journal.schema === DOWNLOAD_SCHEMA &&
            journal.url === details.url &&
            String(journal.expectedHash || '') === String(details.expectedHash || '') &&
            Number(journal.totalSize || 0) === Number(details.totalSize || 0) &&
            Number(journal.chunkSize || 0) === Number(details.chunkSize || 0) &&
            (
                !journal.etag ||
                !details.etag ||
                String(journal.etag) === String(details.etag)
            ) &&
            (
                !journal.lastModified ||
                !details.lastModified ||
                String(journal.lastModified) === String(details.lastModified)
            )
        );
    }

    async function downloadByRanges(url, probe, expectedHash, expectedSize, options) {
        var opts = options || {};
        var store = getContentStore();
        var contentRange = parseContentRange(headerValue(probe.response, 'content-range'));
        var totalSize = Number(contentRange && contentRange.total || expectedSize || 0);
        if (totalSize <= 0) {
            throw new Error('Range response did not declare the asset size.');
        }
        if (expectedSize > 0 && totalSize !== expectedSize) {
            throw new Error('Asset size mismatch: expected ' + expectedSize + ', server reports ' + totalSize);
        }

        var chunkSize = Math.max(1, Math.floor(Number(opts.chunkSize) || DEFAULT_CHUNK_SIZE));
        var chunkCount = Math.ceil(totalSize / chunkSize);
        var canonicalUrl = canonicalizeUrl(url);
        var downloadId = stableDownloadId(canonicalUrl, expectedHash);
        var mimeType = inferMimeType(url, probe.response, opts.mimeType);
        var details = {
            url: canonicalUrl,
            expectedHash: expectedHash,
            totalSize: totalSize,
            chunkSize: chunkSize,
            etag: headerValue(probe.response, 'etag'),
            lastModified: headerValue(probe.response, 'last-modified')
        };
        var journal = await store.getDownload(downloadId);
        if (journal && !journalMatches(journal, details)) {
            await store.clearDownload(downloadId);
            journal = null;
        }
        if (!journal) {
            journal = {
                schema: DOWNLOAD_SCHEMA,
                id: downloadId,
                url: canonicalUrl,
                sourceUrl: url,
                expectedHash: expectedHash,
                totalSize: totalSize,
                chunkSize: chunkSize,
                chunkCount: chunkCount,
                mimeType: mimeType,
                etag: details.etag,
                lastModified: details.lastModified,
                completed: [],
                createdAt: Date.now()
            };
            await store.putDownload(journal);
        }

        var existingChunks = await store.getChunks(downloadId);
        var completed = completedChunkIndexes(existingChunks, totalSize, chunkSize);
        var resumed = completed.length > 0;
        journal.completed = completed.slice();
        await store.putDownload(journal);
        var loaded = completed.reduce(function (total, index) {
            var start = index * chunkSize;
            return total + Math.min(chunkSize, totalSize - start);
        }, 0);
        notifyProgress(opts, {
            phase: resumed ? 'resume' : 'download',
            loaded: loaded,
            total: totalSize,
            completedChunks: completed.length,
            chunkCount: chunkCount
        });

        for (var index = 0; index < chunkCount; index += 1) {
            if (completed.indexOf(index) !== -1) continue;
            var start = index * chunkSize;
            var end = Math.min(totalSize - 1, start + chunkSize - 1);
            var rangeResult = await fetchBytes(url, {
                headers: {
                    Range: 'bytes=' + start + '-' + end
                }
            }, opts);
            if (Number(rangeResult.response.status) === 200) {
                await store.clearDownload(downloadId);
                return commitWholeDownload(
                    url,
                    rangeResult.bytes,
                    rangeResult.response,
                    expectedHash,
                    expectedSize,
                    opts
                );
            }
            if (Number(rangeResult.response.status) !== 206) {
                throw new Error('Server stopped supporting range requests for ' + url);
            }
            var returnedRange = parseContentRange(headerValue(rangeResult.response, 'content-range'));
            if (
                returnedRange &&
                (
                    returnedRange.start !== start ||
                    returnedRange.end !== end ||
                    (returnedRange.total && returnedRange.total !== totalSize)
                )
            ) {
                throw new Error('Server returned the wrong byte range for ' + url);
            }
            var expectedLength = end - start + 1;
            if (rangeResult.bytes.byteLength !== expectedLength) {
                throw new Error(
                    'Incomplete asset chunk ' + index + ': expected ' +
                    expectedLength + ', received ' + rangeResult.bytes.byteLength
                );
            }
            await store.putChunk(downloadId, index, rangeResult.bytes, {
                start: start,
                end: end,
                mimeType: mimeType
            });
            completed.push(index);
            completed.sort(function (a, b) { return a - b; });
            loaded += expectedLength;
            journal.completed = completed.slice();
            await store.putDownload(journal);
            notifyProgress(opts, {
                phase: 'download',
                loaded: loaded,
                total: totalSize,
                completedChunks: completed.length,
                chunkCount: chunkCount
            });
        }

        var chunks = await store.getChunks(downloadId);
        var verifiedIndexes = completedChunkIndexes(chunks, totalSize, chunkSize);
        if (verifiedIndexes.length !== chunkCount) {
            throw new Error('Asset download journal is incomplete after transfer.');
        }
        chunks.sort(function (a, b) { return Number(a.index) - Number(b.index); });
        var blobParts = chunks.map(function (chunk) {
            return asBlob(chunk.data, mimeType);
        });
        var blob = new Blob(blobParts, { type: mimeType });
        if (blob.size !== totalSize) {
            throw new Error('Assembled asset size mismatch.');
        }
        if (window.VellumContentSecurity) {
            var signatureBytes = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
            window.VellumContentSecurity.assertMimeBytes(url, mimeType, signatureBytes);
        }
        var actualHash = await computeBlobSha256(blob, chunks);
        if (expectedHash && actualHash !== expectedHash) {
            await store.clearDownload(downloadId);
            var mismatch = new Error('Asset integrity mismatch for ' + url);
            mismatch.code = 'ASSET_INTEGRITY_MISMATCH';
            throw mismatch;
        }
        var stored = await store.put(actualHash, blob, mimeType, {
            owner: opts.owner || ''
        });
        await store.clearDownload(downloadId);
        notifyProgress(opts, {
            phase: 'complete',
            loaded: totalSize,
            total: totalSize,
            hash: actualHash,
            completedChunks: chunkCount,
            chunkCount: chunkCount
        });
        trace('download-complete', {
            url: canonicalUrl,
            hash: actualHash,
            size: totalSize,
            rangeSupported: true,
            resumed: resumed,
            chunks: chunkCount,
            deduplicated: stored && stored.created === false
        });
        return contentResult(stored, url, actualHash, {
            mimeType: mimeType,
            resumed: resumed,
            rangeSupported: true,
            chunkCount: chunkCount,
            deduplicated: stored && stored.created === false
        });
    }

    async function download(urlInput, options) {
        var opts = options || {};
        var url = resolveUrl(urlInput, opts.baseUrl);
        if (!url) throw new Error('Asset URL is required.');
        var store = getContentStore();
        var expectedHash = normalizeHash(opts.expectedHash || opts.sha256);
        if ((opts.expectedHash || opts.sha256) && !expectedHash) {
            throw new Error('Invalid SHA-256 integrity for asset: ' + url);
        }
        var expectedSize = Math.max(0, Number(opts.expectedSize || opts.size || 0) || 0);
        if (expectedHash) {
            var existing = await store.get(expectedHash);
            if (existing && existing.data != null) {
                if (expectedSize > 0 && Number(existing.size || 0) !== expectedSize) {
                    throw new Error('Stored asset size does not match its manifest.');
                }
                if (opts.owner) {
                    existing = await store.put(
                        expectedHash,
                        existing.data,
                        existing.mimeType || opts.mimeType || 'application/octet-stream',
                        { owner: opts.owner }
                    );
                }
                await store.clearDownload(
                    stableDownloadId(canonicalizeUrl(url), expectedHash)
                ).catch(function () {});
                trace('content-reused', {
                    url: canonicalizeUrl(url),
                    hash: expectedHash,
                    size: Number(existing.size || 0)
                });
                notifyProgress(opts, {
                    phase: 'complete',
                    loaded: Number(existing.size || 0),
                    total: Number(existing.size || 0),
                    hash: expectedHash,
                    reused: true
                });
                return contentResult(existing, url, expectedHash, {
                    reused: true,
                    mimeType: opts.mimeType
                });
            }
        }

        var threshold = Math.max(1, Number(opts.chunkThreshold) || DEFAULT_CHUNK_THRESHOLD);
        var cannotRangeEncodedFile = /\.br(?:[?#]|$)/i.test(url);
        if ((expectedSize > 0 && expectedSize < threshold) || cannotRangeEncodedFile) {
            var whole = await fetchBytes(url, {}, opts);
            return commitWholeDownload(
                url,
                whole.bytes,
                whole.response,
                expectedHash,
                expectedSize,
                opts
            );
        }

        var probe = await fetchBytes(url, {
            headers: {
                Range: 'bytes=0-0'
            }
        }, opts);
        var contentRange = parseContentRange(headerValue(probe.response, 'content-range'));
        var contentEncoding = headerValue(probe.response, 'content-encoding').toLowerCase();
        var supportsRange = Number(probe.response.status) === 206 &&
            !!contentRange &&
            contentRange.total > 0 &&
            (!contentEncoding || contentEncoding === 'identity');
        if (!supportsRange) {
            if (Number(probe.response.status) === 200) {
                return commitWholeDownload(
                    url,
                    probe.bytes,
                    probe.response,
                    expectedHash,
                    expectedSize,
                    opts
                );
            }
            var fallback = await fetchBytes(url, {}, opts);
            return commitWholeDownload(
                url,
                fallback.bytes,
                fallback.response,
                expectedHash,
                expectedSize,
                opts
            );
        }
        if (contentRange.total < threshold) {
            var small = await fetchBytes(url, {}, opts);
            return commitWholeDownload(
                url,
                small.bytes,
                small.response,
                expectedHash,
                expectedSize || contentRange.total,
                opts
            );
        }
        var activeDownloadId = stableDownloadId(canonicalizeUrl(url), expectedHash);
        activeDownloadIds[activeDownloadId] = Math.max(
            0,
            Number(activeDownloadIds[activeDownloadId] || 0) || 0
        ) + 1;
        try {
            return await downloadByRanges(url, probe, expectedHash, expectedSize, opts);
        } finally {
            activeDownloadIds[activeDownloadId] -= 1;
            if (activeDownloadIds[activeDownloadId] <= 0) {
                delete activeDownloadIds[activeDownloadId];
            }
        }
    }

    function trimRegenerableCache(options) {
        var opts = options || {};
        var store = getContentStore();
        if (typeof store.pruneIncompleteDownloads !== 'function') {
            return Promise.resolve({
                deletedDownloads: 0,
                deletedChunks: 0,
                freedBytes: 0,
                preservedDownloads: Object.keys(activeDownloadIds).length,
                unavailable: true
            });
        }
        return store.pruneIncompleteDownloads({
            preserveIds: Object.keys(activeDownloadIds),
            olderThanMs: opts.aggressive ? 0 : Math.max(
                60000,
                Number(opts.olderThanMs || 30 * 60 * 1000) || 30 * 60 * 1000
            )
        });
    }

    function safeAssetName(asset, index) {
        var source = String(
            asset && (asset.publicRef || asset.originalRef || asset.role) || ('asset-' + index)
        );
        var name = source.split(/[?#]/, 1)[0].split('/').pop() || ('asset-' + index);
        name = name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
        return name.substring(0, 120) || ('asset-' + index);
    }

    function buildContentUrl(hashInput, filename, sourceUrl) {
        var hash = normalizeHash(hashInput);
        if (!hash) return '';
        var digest = hash.substring(7);
        try {
            var base = new URL('.', window.location.href);
            var target = new URL(
                '_content/' + digest + '/' + encodeURIComponent(filename || 'asset'),
                base
            );
            if (sourceUrl) target.searchParams.set('source', resolveUrl(sourceUrl));
            return target.href;
        } catch (e) {
            return './_content/' + digest + '/' + encodeURIComponent(filename || 'asset');
        }
    }

    function canServeLocally() {
        try {
            return !!(
                window.navigator &&
                window.navigator.serviceWorker &&
                window.navigator.serviceWorker.controller
            );
        } catch (e) {
            return false;
        }
    }

    async function mapWithConcurrency(items, concurrencyInput, iteratee) {
        var values = Array.isArray(items) ? items : [];
        if (!values.length) return [];
        var concurrency = Math.max(1, Math.min(values.length, Number(concurrencyInput) || 1));
        var results = new Array(values.length);
        var cursor = 0;
        var worker = async function () {
            while (true) {
                var index = cursor;
                cursor += 1;
                if (index >= values.length) return;
                results[index] = await iteratee(values[index], index);
            }
        };
        var workers = [];
        for (var index = 0; index < concurrency; index += 1) workers.push(worker());
        await Promise.all(workers);
        return results;
    }

    async function installManifestAssets(manifestInput, manifestUrl, options) {
        var manifest = manifestInput && typeof manifestInput === 'object' ? manifestInput : {};
        var assets = Array.isArray(manifest.assets) ? manifest.assets.filter(function (asset) {
            return !!(asset && typeof asset === 'object' && String(asset.publicRef || '').trim());
        }) : [];
        var opts = options || {};
        if (!assets.length) {
            return { assets: [], replacements: {}, localServing: canServeLocally() };
        }
        var owner = String(opts.owner || 'manifest:' + canonicalizeUrl(manifestUrl));
        var results = await mapWithConcurrency(
            assets,
            Math.max(1, Number(opts.concurrency) || 4),
            async function (asset, index) {
                var sourceUrl = resolveUrl(asset.publicRef, manifestUrl);
                try {
                    var result = await download(sourceUrl, {
                        expectedHash: asset.sha256 || asset.hash || '',
                        expectedSize: asset.size || asset.sizeBytes || 0,
                        mimeType: asset.mimeType || '',
                        owner: owner,
                        attempts: opts.attempts,
                        timeoutMs: opts.timeoutMs,
                        chunkSize: opts.chunkSize,
                        chunkThreshold: opts.chunkThreshold,
                        onProgress: typeof opts.onProgress === 'function'
                            ? function (progress) {
                                opts.onProgress(Object.assign({}, progress, {
                                    assetIndex: index,
                                    assetCount: assets.length,
                                    assetUrl: sourceUrl,
                                    role: String(asset.role || '')
                                }));
                            }
                            : null
                    });
                    return {
                        ok: true,
                        asset: asset,
                        sourceUrl: sourceUrl,
                        localUrl: buildContentUrl(
                            result.sha256,
                            safeAssetName(asset, index),
                            sourceUrl
                        ),
                        result: result
                    };
                } catch (error) {
                    if (asset.optional === true) {
                        return {
                            ok: false,
                            optional: true,
                            asset: asset,
                            sourceUrl: sourceUrl,
                            error: error
                        };
                    }
                    throw error;
                }
            }
        );
        var localServing = canServeLocally();
        var replacements = {};
        if (localServing) {
            results.forEach(function (entry) {
                if (!entry || !entry.ok || !entry.localUrl) return;
                var rawRef = String(entry.asset.publicRef || '').trim();
                replacements[rawRef] = entry.localUrl;
                replacements[entry.sourceUrl] = entry.localUrl;
                replacements[canonicalizeUrl(entry.sourceUrl)] = entry.localUrl;
            });
        }
        trace('manifest-assets-ready', {
            manifestUrl: canonicalizeUrl(manifestUrl),
            assetCount: assets.length,
            replacementCount: Object.keys(replacements).length,
            localServing: localServing,
            reused: results.filter(function (entry) {
                return entry && entry.ok && entry.result && entry.result.reused;
            }).length,
            resumed: results.filter(function (entry) {
                return entry && entry.ok && entry.result && entry.result.resumed;
            }).length
        });
        return {
            assets: results,
            replacements: replacements,
            localServing: localServing
        };
    }

    window.VellumAssetStore = {
        download: download,
        installManifestAssets: installManifestAssets,
        computeBlobSha256: computeBlobSha256,
        buildContentUrl: buildContentUrl,
        canServeLocally: canServeLocally,
        trimRegenerableCache: trimRegenerableCache,
        getStats: function () {
            return getContentStore().getStats();
        },
        constants: {
            chunkSize: DEFAULT_CHUNK_SIZE,
            chunkThreshold: DEFAULT_CHUNK_THRESHOLD,
            schema: DOWNLOAD_SCHEMA
        },
        _test: {
            IncrementalSha256: IncrementalSha256,
            computeBlobSha256: computeBlobSha256,
            parseContentRange: parseContentRange,
            canonicalizeUrl: canonicalizeUrl,
            stableDownloadId: stableDownloadId
        }
    };
})();
