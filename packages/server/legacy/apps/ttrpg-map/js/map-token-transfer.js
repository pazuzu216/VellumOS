(function (root) {
    'use strict';
    var KINDS = ['create-token-upload', 'create-player-token-direct', 'token-status-variants'];
    var MAX_MANIFEST_BYTES = 128 * 1024;
    var MAX_RESOURCE_BYTES = 64 * 1024 * 1024;
    var MAX_TOTAL_BYTES = 256 * 1024 * 1024;
    var MAX_RESOURCES = 100;
    var BINARY_KEYS = ['contentBase64', 'inlineContentBase64', 'sourceInlineContentBase64'];

    function failure(code) { var error = new Error(code); error.code = code; return error; }
    function segment(value) {
        var text = String(value || '');
        if (!/^[a-zA-Z0-9_-]{1,160}$/.test(text)) throw failure('TOKEN_TRANSFER_INVALID_ID');
        return text;
    }
    function owner(value) {
        var text = String(value || '');
        if (!/^[a-zA-Z0-9._-]{1,64}$/.test(text) || text === '.' || text === '..') throw failure('TOKEN_TRANSFER_INVALID_OWNER');
        return text;
    }
    function prefix(login, gameId, operationId) {
        return '/~' + owner(login) + '/apps/ttrpg-map/game-assets__game_' + segment(gameId) + '/transfers/' + segment(operationId) + '/';
    }
    function abort(signal) { if (signal && signal.aborted) throw failure('TOKEN_TRANSFER_CANCELLED'); }
    function bytesFromBase64(text) {
        var binary = root.atob(String(text).replace(/\s+/g, ''));
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }
    function base64FromBytes(bytes) {
        var chunks = [];
        for (var i = 0; i < bytes.length; i += 32768) chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 32768)));
        return root.btoa(chunks.join(''));
    }
    async function hash(bytes) {
        if (!root.crypto || !root.crypto.subtle) throw failure('TOKEN_TRANSFER_HASH_UNAVAILABLE');
        var digest = new Uint8Array(await root.crypto.subtle.digest('SHA-256', bytes));
        return Array.from(digest).map(function (value) { return value.toString(16).padStart(2, '0'); }).join('');
    }
    function safeKey(key) { return key !== '__proto__' && key !== 'constructor' && key !== 'prototype'; }

    function create(options) {
        var opts = options || {};
        var uploadQueue = [];
        var activeUploads = 0;
        function runUploads() {
            while (activeUploads < 2 && uploadQueue.length) {
                var job = uploadQueue.shift();
                activeUploads++;
                (function (task) {
                    Promise.resolve().then(function () { abort(task.signal); return task.run(); }).then(task.resolve, task.reject)
                        .finally(function () { activeUploads--; runUploads(); });
                })(job);
            }
        }
        function upload(path, blob, signal) {
            return new Promise(function (resolve, reject) {
                uploadQueue.push({ run: function () { return opts.upload(path, blob, signal); }, signal: signal, resolve: resolve, reject: reject });
                runUploads();
            });
        }
        function notify(operation, phase, extra) {
            operation.phase = phase;
            if (typeof opts.onPhase === 'function') opts.onPhase(Object.assign({ operationId: operation.id,
                kind: operation.kind, phase: phase, resourceCount: operation.resources.length,
                queueLength: uploadQueue.length, activeUploads: activeUploads }, extra || {}));
        }
        async function stage(payload, context, previous) {
            var ctx = context || {};
            if (KINDS.indexOf(ctx.kind) < 0) throw failure('TOKEN_TRANSFER_KIND_UNSUPPORTED');
            var operation = previous || { id: segment(ctx.operationId), kind: ctx.kind, resources: [], confirmed: new Set() };
            try {
            if (operation.id !== ctx.operationId || operation.kind !== ctx.kind || (operation.context &&
                (operation.context.gameId !== ctx.gameId || operation.context.actorLogin !== ctx.actorLogin ||
                 operation.context.gmLogin !== ctx.gmLogin || operation.context.sceneId !== String(ctx.sceneId || '') ||
                 operation.context.projectId !== String(ctx.projectId || '')))) {
                throw failure('TOKEN_TRANSFER_CONTEXT_MISMATCH');
            }
            operation.context = { gameId: segment(ctx.gameId), actorLogin: owner(ctx.actorLogin), gmLogin: owner(ctx.gmLogin),
                sceneId: String(ctx.sceneId || ''), projectId: String(ctx.projectId || ''), kind: ctx.kind };
            operation.base = prefix(ctx.actorLogin, ctx.gameId, operation.id);
            operation.path = 'public_html' + operation.base.substring(('/~' + ctx.actorLogin).length);
            var byHash = new Map();
            operation.resources.forEach(function (resource) { byHash.set(resource.sha256 + ':' + resource.mimeType, resource); });
            notify(operation, 'preparing');
            async function resource(bytes, mimeType, encoding) {
                abort(ctx.signal);
                if (!bytes.length || bytes.length > MAX_RESOURCE_BYTES) throw failure('TOKEN_TRANSFER_RESOURCE_TOO_LARGE');
                var digest = await hash(bytes);
                var key = digest + ':' + mimeType;
                var entry = byHash.get(key);
                if (!entry) {
                    entry = { id: 'resource-' + operation.resources.length, filename: digest + '.bin',
                        size: bytes.length, sha256: digest, mimeType: String(mimeType || 'application/octet-stream'), bytes: bytes };
                    if (operation.resources.length >= MAX_RESOURCES) throw failure('TOKEN_TRANSFER_TOO_MANY_RESOURCES');
                    operation.resources.push(entry);
                    byHash.set(key, entry);
                }
                return { $mapTokenResource: entry.id, encoding: encoding };
            }
            async function strip(value, parent, key, depth) {
                if (depth > 32) throw failure('TOKEN_TRANSFER_INVALID_MANIFEST');
                if (typeof value === 'string' && value && BINARY_KEYS.indexOf(key) >= 0) {
                    var mime = key === 'sourceInlineContentBase64' ? parent.sourceInlineMimeType
                        : (parent.inlineMimeType || parent.mimeType);
                    return resource(bytesFromBase64(value), mime || 'image/png', 'base64');
                }
                if (typeof value === 'string' && /^data:[^;,]+;base64,/.test(value)) {
                    var marker = value.indexOf(',');
                    return resource(bytesFromBase64(value.slice(marker + 1)), value.slice(5, value.indexOf(';')), 'data-url');
                }
                if (value && typeof value === 'object') {
                    if (value instanceof root.Blob) return resource(new Uint8Array(await value.arrayBuffer()), value.type, 'base64');
                    var result = Array.isArray(value) ? [] : {};
                    for (var property of Object.keys(value)) {
                        if (!safeKey(property)) throw failure('TOKEN_TRANSFER_INVALID_MANIFEST');
                        result[property] = await strip(value[property], value, property, depth + 1);
                    }
                    return result;
                }
                return value;
            }
            if (!operation.content) operation.content = await strip(payload, null, '', 0);
            var total = operation.resources.reduce(function (sum, entry) { return sum + entry.size; }, 0);
            if (total > MAX_TOTAL_BYTES) throw failure('TOKEN_TRANSFER_TOO_LARGE');
            notify(operation, 'uploading', { bytes: total });
            abort(ctx.signal);
            await upload(operation.path + '.access', new root.Blob(['allow: ' + [ctx.actorLogin, ctx.gmLogin].join(',') + '\n'], { type: 'text/plain' }), ctx.signal);
            var settled = await Promise.allSettled(operation.resources.map(async function (entry) {
                if (operation.confirmed.has(entry.id)) return;
                await upload(operation.path + entry.filename, new root.Blob([entry.bytes], { type: entry.mimeType }), ctx.signal);
                operation.confirmed.add(entry.id);
                notify(operation, 'uploading', { bytes: total, confirmedResources: operation.confirmed.size });
            }));
            var rejected = settled.find(function (result) { return result.status === 'rejected'; });
            if (rejected) { rejected.reason.operation = operation; notify(operation, 'failed', { code: rejected.reason.code || rejected.reason.message }); throw rejected.reason; }
            abort(ctx.signal);
            var manifest = { version: 1, operationId: operation.id, gameId: ctx.gameId, actorLogin: ctx.actorLogin,
                sceneId: ctx.sceneId, kind: ctx.kind, content: operation.content, resources: operation.resources.map(function (entry) {
                    return { id: entry.id, filename: entry.filename, size: entry.size, sha256: entry.sha256, mimeType: entry.mimeType };
                }) };
            var manifestBytes = new root.TextEncoder().encode(JSON.stringify(manifest));
            if (manifestBytes.length > MAX_MANIFEST_BYTES) throw failure('TOKEN_TRANSFER_MANIFEST_TOO_LARGE');
            operation.ref = { version: 1, operationId: operation.id, manifestUrl: operation.base + 'manifest.json',
                size: manifestBytes.length, sha256: await hash(manifestBytes) };
            var journal = { version: 1, operationId: operation.id, context: operation.context, ref: operation.ref,
                resources: manifest.resources };
            await upload(operation.path + 'operation.json', new root.Blob([JSON.stringify(journal)], { type: 'application/json' }), ctx.signal);
            await upload(operation.path + 'manifest.json', new root.Blob([manifestBytes], { type: 'application/json' }), ctx.signal);
            notify(operation, 'ready', { bytes: total });
            return operation;
            } catch (error) {
                error.operation = operation;
                notify(operation, 'failed', { code: error.code || error.message });
                throw error;
            }
        }
        async function read(url, expected, signal) {
            abort(signal);
            var value = await opts.read(url, expected.size, signal);
            var bytes = value instanceof Uint8Array ? value : new Uint8Array(value instanceof root.Blob ? await value.arrayBuffer() : value);
            if (bytes.length !== expected.size) throw failure('TOKEN_TRANSFER_SIZE_MISMATCH');
            if (await hash(bytes) !== expected.sha256) throw failure('TOKEN_TRANSFER_HASH_MISMATCH');
            return bytes;
        }
        async function load(ref, context) {
            var ctx = context || {};
            var base = prefix(ctx.actorLogin, ctx.gameId, ref.operationId);
            if (ref.version !== 1 || ref.manifestUrl !== base + 'manifest.json' ||
                !Number.isInteger(ref.size) || ref.size <= 0 || ref.size > MAX_MANIFEST_BYTES || !/^[a-f0-9]{64}$/.test(ref.sha256)) {
                throw failure('TOKEN_TRANSFER_INVALID_REFERENCE');
            }
            var manifest = JSON.parse(new root.TextDecoder().decode(await read(ref.manifestUrl, ref, ctx.signal)));
            if (manifest.version !== 1 || manifest.operationId !== ref.operationId || manifest.gameId !== ctx.gameId ||
                manifest.actorLogin !== ctx.actorLogin || manifest.kind !== ctx.kind || manifest.sceneId !== ctx.sceneId ||
                KINDS.indexOf(manifest.kind) < 0 || !Array.isArray(manifest.resources) || manifest.resources.length > MAX_RESOURCES) {
                throw failure('TOKEN_TRANSFER_CONTEXT_MISMATCH');
            }
            var resources = new Map();
            var total = 0;
            for (var item of manifest.resources) {
                if (!item || !/^resource-\d+$/.test(item.id) || resources.has(item.id) ||
                    item.filename !== item.sha256 + '.bin' || !/^[a-f0-9]{64}$/.test(item.sha256) ||
                    !Number.isInteger(item.size) || item.size <= 0 || item.size > MAX_RESOURCE_BYTES ||
                    typeof item.mimeType !== 'string' || item.mimeType.length > 128) throw failure('TOKEN_TRANSFER_INVALID_RESOURCE');
                total += item.size;
                if (total > MAX_TOTAL_BYTES) throw failure('TOKEN_TRANSFER_TOO_LARGE');
                var bytes = await read(base + item.filename, item, ctx.signal);
                resources.set(item.id, { bytes: bytes, mimeType: item.mimeType });
            }
            function restore(value, depth, property) {
                if (depth > 32) throw failure('TOKEN_TRANSFER_INVALID_MANIFEST');
                if (typeof value === 'string' && value && (BINARY_KEYS.indexOf(property) >= 0 || /^data:/i.test(value))) {
                    throw failure('TOKEN_TRANSFER_INLINE_RESOURCE_FORBIDDEN');
                }
                if (value && typeof value === 'object' && value.$mapTokenResource) {
                    var entry = resources.get(value.$mapTokenResource);
                    if (!entry || ['base64', 'data-url'].indexOf(value.encoding) < 0) throw failure('TOKEN_TRANSFER_RESOURCE_MISSING');
                    var base64 = base64FromBytes(entry.bytes);
                    return value.encoding === 'data-url' ? 'data:' + entry.mimeType + ';base64,' + base64 : base64;
                }
                if (value && typeof value === 'object') {
                    var result = Array.isArray(value) ? [] : {};
                    Object.keys(value).forEach(function (key) {
                        if (!safeKey(key)) throw failure('TOKEN_TRANSFER_INVALID_MANIFEST');
                        result[key] = restore(value[key], depth + 1, key);
                    });
                    return result;
                }
                return value;
            }
            return { payload: restore(manifest.content, 0), manifest: manifest };
        }
        async function cleanup(operation) {
            if (!operation || typeof opts.remove !== 'function') return;
            async function remove(path) {
                try { await opts.remove(path); }
                catch (error) {
                    if (['FILE_NOT_FOUND', 'File not found', 'ENOENT'].indexOf(error.code || error.message) < 0) throw error;
                }
            }
            for (var entry of operation.resources) await remove(operation.path + entry.filename);
            await remove(operation.path + 'manifest.json');
            await remove(operation.path + 'operation.json');
            await remove(operation.path + '.access');
            notify(operation, 'cleaned');
        }
        function restoreJournal(journal, context) {
            var ctx = context || {}, original = journal && journal.context;
            if (!journal || journal.version !== 1 || !original || original.actorLogin !== ctx.actorLogin ||
                original.gameId !== ctx.gameId || original.projectId !== ctx.projectId || original.gmLogin !== ctx.gmLogin ||
                KINDS.indexOf(original.kind) < 0 || journal.ref.operationId !== journal.operationId) {
                throw failure('TOKEN_TRANSFER_CONTEXT_MISMATCH');
            }
            var base = prefix(ctx.actorLogin, ctx.gameId, journal.operationId), ref = journal.ref;
            if (ref.version !== 1 || ref.manifestUrl !== base + 'manifest.json' || !Number.isInteger(ref.size) ||
                ref.size <= 0 || ref.size > MAX_MANIFEST_BYTES || !/^[a-f0-9]{64}$/.test(ref.sha256) ||
                !Array.isArray(journal.resources) || journal.resources.length > MAX_RESOURCES) throw failure('TOKEN_TRANSFER_INVALID_REFERENCE');
            var total = 0, ids = new Set();
            journal.resources.forEach(function (item) {
                if (!item || !/^resource-\d+$/.test(item.id) || ids.has(item.id) || !/^[a-f0-9]{64}$/.test(item.sha256) ||
                    item.filename !== item.sha256 + '.bin' || !Number.isInteger(item.size) || item.size <= 0 ||
                    item.size > MAX_RESOURCE_BYTES) throw failure('TOKEN_TRANSFER_INVALID_RESOURCE');
                total += item.size; ids.add(item.id);
            });
            if (total > MAX_TOTAL_BYTES) throw failure('TOKEN_TRANSFER_TOO_LARGE');
            return { id: journal.operationId, kind: original.kind, context: original, ref: ref, base: base,
                path: 'public_html' + base.substring(('/~' + ctx.actorLogin).length),
                resources: journal.resources, confirmed: new Set() };
        }
        async function resume(operation, signal) {
            var loaded = await load(operation.ref, Object.assign({}, operation.context, { signal: signal }));
            operation.content = loaded.manifest.content;
            operation.resources = loaded.manifest.resources;
            operation.confirmed = new Set(operation.resources.map(function (entry) { return entry.id; }));
            return loaded.payload;
        }
        async function readJournal(url, signal) {
            var bytes = await opts.read(url, 32768, signal);
            if (bytes.length > 32768) throw failure('TOKEN_TRANSFER_INVALID_JOURNAL');
            return JSON.parse(new root.TextDecoder().decode(bytes));
        }
        return { stage: stage, load: load, cleanup: cleanup, readJournal: readJournal,
            restoreJournal: restoreJournal, resume: resume, supportedKinds: KINDS.slice() };
    }
    root.MapTokenTransfer = { create: create, prefix: prefix, hash: hash, supportedKinds: KINDS.slice() };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.MapTokenTransfer;
})(typeof window !== 'undefined' ? window : globalThis);
