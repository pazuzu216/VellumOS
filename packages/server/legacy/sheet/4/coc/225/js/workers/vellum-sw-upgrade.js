(function (root) {
    'use strict';

    var RUNTIME_VERSION = '1.5.6';

    function create(options) {
        options = options || {};
        var build = options.build || {};
        var cachesApi = options.caches || root.caches;
        var fetchFn = options.fetch || root.fetch.bind(root);
        var cryptoApi = options.crypto || root.crypto;
        var RequestCtor = options.Request || root.Request;
        var ResponseCtor = options.Response || root.Response;
        var scopeUrl = new URL(options.scopeUrl || (root.registration && root.registration.scope) || root.location.href);
        var notify = typeof options.notify === 'function' ? options.notify : function () {};
        var now = typeof options.now === 'function' ? options.now : function () { return Date.now(); };
        var wait = typeof options.wait === 'function'
            ? options.wait
            : function (delayMs) {
                return new Promise(function (resolve) {
                    if (root && typeof root.setTimeout === 'function') {
                        root.setTimeout(resolve, Math.max(0, Number(delayMs) || 0));
                        return;
                    }
                    resolve();
                });
            };
        var cachePrefix = String(options.cachePrefix || 'vellumos-');
        var metadataCacheName = String(options.metadataCacheName || 'vellumos-upgrade-meta-v1');
        var runtimeCacheName = String(options.runtimeCacheName || 'vellumos-runtime-v1');
        var runtimeCacheMaxEntries = Math.max(32, Math.floor(Number(options.runtimeCacheMaxEntries) || 256));
        var runtimeCacheTargetEntries = Math.max(16, Math.min(
            runtimeCacheMaxEntries,
            Math.floor(Number(options.runtimeCacheTargetEntries) || (runtimeCacheMaxEntries * 0.75))
        ));
        var runtimeCacheMaintenanceEvery = Math.max(1, Math.floor(Number(options.runtimeCacheMaintenanceEvery) || 16));
        var runtimeCacheMaxBytes = Math.max(0, Math.floor(Number(options.runtimeCacheMaxBytes) || 0));
        var configuredRuntimeCacheTargetBytes = Number(options.runtimeCacheTargetBytes);
        var runtimeCacheTargetBytes = runtimeCacheMaxBytes > 0
            ? Math.max(0, Math.min(
                runtimeCacheMaxBytes,
                isFinite(configuredRuntimeCacheTargetBytes)
                    ? Math.floor(configuredRuntimeCacheTargetBytes)
                    : Math.floor(runtimeCacheMaxBytes * 0.75)
            ))
            : 0;
        var buildId = String(build.id || 'development');
        var buildCacheName = cachePrefix + buildId;
        var generatedBuildKey = 'js/generated/vellum-build.js';
        var managedAssetKeys = transactionAssetKeys().reduce(function (result, assetKey) {
            result[assetKey] = true;
            return result;
        }, {});
        var stateRequest = new RequestCtor(new URL('__vellumos_upgrade__/state.json', scopeUrl).href);
        var stateLocks = options.locks || root.navigator && root.navigator.locks;
        var stateLockName = metadataCacheName + ':' + stateRequest.url;
        var stateValue = null;
        var stateLoadPromise = null;
        var stateMutation = Promise.resolve();
        var runtimeCacheWrites = 0;
        var runtimeCacheMaintenancePromise = null;
        var pendingRuntimeCacheMaintenance = null;
        var runtimeCacheByteIndex = null;
        var runtimeCacheMaintenanceTimeoutMs = Math.max(100, Math.min(
            5000, Number(options.runtimeCacheMaintenanceTimeoutMs) || 1000
        ));

        function defaultState() {
            return {
                schema: 1,
                runtimeVersion: RUNTIME_VERSION,
                phase: 'idle',
                activeBuildId: '',
                previousBuildId: '',
                lastKnownGoodBuildId: '',
                candidateBuildId: '',
                failedBuildId: '',
                verifiedAssets: 0,
                totalAssets: 0,
                reusedAssets: 0,
                resumedAssets: 0,
                downloadedAssets: 0,
                installedAt: 0,
                activatedAt: 0,
                healthyAt: 0,
                rolledBackAt: 0,
                updatedAt: now(),
                lastError: null,
                lastEvent: null,
                history: [],
                clientBuilds: {}
            };
        }

        function copy(value) {
            return value == null ? value : JSON.parse(JSON.stringify(value));
        }

        function normalizeError(error, fallbackStage) {
            var details = error && error.details && typeof error.details === 'object'
                ? copy(error.details)
                : {};
            details.stage = String(details.stage || fallbackStage || 'unknown');
            details.code = String(details.code || error && error.code || 'UPGRADE_FAILED');
            details.message = String(details.message || error && error.message || error || 'Unknown service worker upgrade error').slice(0, 1000);
            details.asset = String(details.asset || '').slice(0, 500);
            details.expected = String(details.expected || '').slice(0, 128);
            details.actual = String(details.actual || '').slice(0, 128);
            details.at = Number(details.at || now());
            return details;
        }

        function createUpgradeError(code, message, details) {
            var error = new Error(String(message || code || 'Service worker upgrade failed'));
            error.code = String(code || 'UPGRADE_FAILED');
            error.details = Object.assign({}, details || {}, {
                code: error.code,
                message: error.message
            });
            return error;
        }

        function appendHistory(state, kind, details) {
            var history = Array.isArray(state.history) ? state.history.slice() : [];
            var event = {
                kind: String(kind || 'event'),
                buildId: String(details && details.buildId || buildId),
                at: now(),
                details: details && typeof details === 'object' ? copy(details) : {}
            };
            history.push(event);
            state.history = history.slice(-20);
            state.lastEvent = event;
            state.updatedAt = event.at;
            return state;
        }

        function normalizeState(input) {
            var state = Object.assign(defaultState(), input && typeof input === 'object' ? input : {});
            state.history = Array.isArray(state.history) ? state.history.slice(-20) : [];
            state.clientBuilds = state.clientBuilds && typeof state.clientBuilds === 'object'
                ? state.clientBuilds
                : {};
            return state;
        }

        function readStateFresh() {
            return cachesApi.open(metadataCacheName).then(function (cache) {
                return cache.match(stateRequest);
            }).then(function (response) {
                if (!response) return defaultState();
                return response.json().then(normalizeState, function () { return defaultState(); });
            }).catch(function () {
                return defaultState();
            });
        }

        function readState() {
            if (stateValue) return Promise.resolve(copy(stateValue));
            if (!stateLoadPromise) {
                stateLoadPromise = readStateFresh().then(function (state) {
                    stateValue = state;
                    return copy(state);
                }).finally(function () {
                    stateLoadPromise = null;
                });
            }
            return stateLoadPromise;
        }

        function writeState(state) {
            state = normalizeState(state);
            state.runtimeVersion = RUNTIME_VERSION;
            state.updatedAt = now();
            var response = new ResponseCtor(JSON.stringify(state), {
                status: 200,
                headers: {
                    'content-type': 'application/json',
                    'cache-control': 'no-store'
                }
            });
            return cachesApi.open(metadataCacheName).then(function (cache) {
                return cache.put(stateRequest, response);
            }).then(function () {
                stateValue = state;
                return copy(state);
            });
        }

        function mutateState(mutator) {
            var update = function () {
                return readStateFresh().then(function (state) {
                    state = normalizeState(state);
                    var result = mutator(state) || state;
                    return writeState(result);
                });
            };
            var operation = stateMutation.then(function () {
                // The active and waiting workers share one durable status key.
                // Instance-local queues alone can overwrite a newer activation.
                return stateLocks && typeof stateLocks.request === 'function'
                    ? stateLocks.request(stateLockName, update)
                    : update();
            });
            stateMutation = operation.catch(function () {});
            return operation;
        }

        function cacheNameForBuild(targetBuildId) {
            return targetBuildId ? cachePrefix + String(targetBuildId) : '';
        }

        function encodedAssetPath(assetKey) {
            return String(assetKey || '').split('/').map(function (segment) {
                return encodeURIComponent(segment);
            }).join('/');
        }

        function candidateRequest(targetBuildId, assetKey) {
            var path = '__vellumos_build_cache__/' + encodeURIComponent(String(targetBuildId || '')) + '/' + encodedAssetPath(assetKey);
            return new RequestCtor(new URL(path, scopeUrl).href);
        }

        function networkRequest(assetKey) {
            return new RequestCtor(new URL(String(assetKey || ''), scopeUrl).href, {
                cache: 'no-store',
                credentials: 'same-origin'
            });
        }

        function markerRequest(targetBuildId) {
            return candidateRequest(targetBuildId, '__build_marker__.json');
        }

        function bytesToHex(buffer) {
            return Array.prototype.map.call(new Uint8Array(buffer), function (value) {
                return value.toString(16).padStart(2, '0');
            }).join('');
        }

        function isTextAssetPath(assetKey) {
            var assetPath = String(assetKey || '').replace(/\\/g, '/');
            return /\.(?:cjs|css|csv|frag|glsl|html?|js|json|map|md|mjs|svg|txt|vert|webmanifest|xml)(?:\.br)?$/i.test(assetPath)
                || /(?:^|\/)(?:[^/]*\.)?(?:license|notice|copying)$/i.test(assetPath);
        }

        function responseIntegrityBuffer(response, assetKey) {
            if (!isTextAssetPath(assetKey)) return response.arrayBuffer();
            return response.text().then(function (text) {
                return new ResponseCtor(
                    String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
                ).arrayBuffer();
            });
        }

        function sha256Response(response, assetKey) {
            if (!cryptoApi || !cryptoApi.subtle || typeof cryptoApi.subtle.digest !== 'function') {
                return Promise.reject(createUpgradeError('CRYPTO_UNAVAILABLE', 'SHA-256 is unavailable', {
                    stage: 'verify'
                }));
            }
            return responseIntegrityBuffer(response, assetKey).then(function (buffer) {
                return cryptoApi.subtle.digest('SHA-256', buffer);
            }).then(bytesToHex);
        }

        function verifyGeneratedBuild(response, assetKey) {
            return response.text().then(function (text) {
                var escapedBuildId = buildId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                var idPattern = new RegExp('"id"\\s*:\\s*"' + escapedBuildId + '"');
                var schemaPattern = new RegExp('"schema"\\s*:\\s*' + String(Number(build.schema || 0)));
                if (!idPattern.test(text) || !schemaPattern.test(text)) {
                    throw createUpgradeError('BUILD_MANIFEST_MISMATCH', 'Generated build manifest does not match the candidate worker', {
                        stage: 'verify',
                        asset: assetKey,
                        expected: buildId,
                        actual: 'different build manifest'
                    });
                }
                return true;
            });
        }

        function verifyResponse(response, assetKey) {
            if (assetKey === generatedBuildKey) return verifyGeneratedBuild(response.clone(), assetKey);
            var integrity = build.integrity && build.integrity[assetKey];
            if (!integrity) {
                return Promise.reject(createUpgradeError('INTEGRITY_MISSING', 'No integrity digest for candidate asset', {
                    stage: 'verify',
                    asset: assetKey
                }));
            }
            return sha256Response(response.clone(), assetKey).then(function (actual) {
                if (actual !== integrity) {
                    throw createUpgradeError('INTEGRITY_MISMATCH', 'Candidate asset failed SHA-256 verification', {
                        stage: 'verify',
                        asset: assetKey,
                        expected: integrity,
                        actual: actual
                    });
                }
                return true;
            });
        }

        function transactionAssetKeys() {
            var declared = Array.isArray(build.transactionAssets)
                ? build.transactionAssets.map(String).filter(Boolean)
                : [];
            var keys = (declared.length ? declared : Object.keys(build.integrity || {}))
                .filter(function (assetKey, index, values) {
                    return (
                        assetKey === generatedBuildKey
                        || !!(build.integrity && build.integrity[assetKey])
                    ) && values.indexOf(assetKey) === index;
                })
                .sort();
            if (keys.indexOf('index.html') === -1 && build.integrity && build.integrity['index.html']) {
                keys.unshift('index.html');
            }
            if (keys.indexOf(generatedBuildKey) === -1) keys.unshift(generatedBuildKey);
            return keys;
        }

        function detectLegacyActiveBuild() {
            return cachesApi.keys().then(function (names) {
                var candidates = (names || []).filter(function (name) {
                    return name.indexOf(cachePrefix) === 0 &&
                        name !== buildCacheName &&
                        name !== metadataCacheName &&
                        name !== runtimeCacheName;
                });
                if (!candidates.length) return '';
                return String(candidates[candidates.length - 1]).slice(cachePrefix.length);
            });
        }

        function findReusableResponse(targetBuildId, assetKey) {
            if (!targetBuildId || targetBuildId === buildId || assetKey === generatedBuildKey) {
                return Promise.resolve(null);
            }
            return cachesApi.open(cacheNameForBuild(targetBuildId)).then(function (cache) {
                return cache.match(candidateRequest(targetBuildId, assetKey)).then(function (response) {
                    if (response) return response;
                    return matchLegacyRequest(cache, networkRequest(assetKey), assetKey);
                });
            }).then(function (response) {
                if (!response) return null;
                return verifyResponse(response.clone(), assetKey).then(function () {
                    return response;
                }, function () {
                    return null;
                });
            }).catch(function () {
                return null;
            });
        }

        function downloadAsset(cache, assetKey, maxAttempts, retryDelayMs) {
            var attempt = 0;
            var attempts = Math.max(1, Math.min(6, Number(maxAttempts) || 4));
            var baseDelay = Math.max(0, Math.min(5000, Number(retryDelayMs) || 350));

            function tryDownload() {
                attempt += 1;
                return Promise.resolve().then(function () {
                    return fetchFn(networkRequest(assetKey));
                }).catch(function (error) {
                    throw createUpgradeError('ASSET_FETCH_FAILED', 'Could not fetch candidate asset', {
                        stage: 'fetch',
                        asset: assetKey,
                        actual: error && error.message ? error.message : String(error || 'network error')
                    });
                }).then(function (response) {
                    if (!response || !response.ok) {
                        throw createUpgradeError('ASSET_FETCH_FAILED', 'Could not fetch candidate asset', {
                            stage: 'fetch',
                            asset: assetKey,
                            actual: response ? String(response.status) : 'no response'
                        });
                    }
                    return verifyResponse(response, assetKey).then(function () {
                        return cache.put(candidateRequest(buildId, assetKey), response.clone());
                    });
                }).then(function () {
                    return 'downloaded';
                }).catch(function (error) {
                    var code = String(error && (error.code || error.details && error.details.code) || '');
                    var retryable = code !== 'CRYPTO_UNAVAILABLE' && code !== 'INTEGRITY_MISSING';
                    if (!retryable || attempt >= attempts) {
                        if (error && error.details && typeof error.details === 'object') {
                            error.details.attempts = attempt;
                            error.details.maxAttempts = attempts;
                        }
                        throw error;
                    }
                    var delayMs = Math.min(5000, baseDelay * Math.pow(2, attempt - 1));
                    notify('upgrade-asset-retry', {
                        buildId: buildId,
                        asset: assetKey,
                        attempt: attempt,
                        maxAttempts: attempts,
                        delayMs: delayMs,
                        error: normalizeError(error, 'install')
                    });
                    return wait(delayMs).then(tryDownload);
                });
            }

            return tryDownload();
        }

        function findResumableResponse(cache, assetKey) {
            var request = candidateRequest(buildId, assetKey);
            return cache.match(request).then(function (response) {
                if (!response) return null;
                return verifyResponse(response.clone(), assetKey).then(function () {
                    return response;
                }, function () {
                    return cache.delete(request).then(function () { return null; });
                });
            }).catch(function () {
                return cache.delete(request).catch(function () { return false; }).then(function () { return null; });
            });
        }

        function installAsset(cache, assetKey, reusableBuildId, maxAttempts, retryDelayMs) {
            return findResumableResponse(cache, assetKey).then(function (resumable) {
                if (resumable) return 'resumed';
                return findReusableResponse(reusableBuildId, assetKey).then(function (response) {
                    if (!response) return downloadAsset(cache, assetKey, maxAttempts, retryDelayMs);
                    return cache.put(candidateRequest(buildId, assetKey), response.clone()).then(function () {
                        return 'reused';
                    });
                });
            });
        }

        function install(optionsInput) {
            var installOptions = optionsInput || {};
            var concurrency = Math.max(1, Math.min(12, Number(installOptions.concurrency) || 6));
            var maxAttempts = Math.max(1, Math.min(6, Number(installOptions.maxAttempts) || 4));
            var retryDelayMs = Math.max(0, Math.min(5000, Number(installOptions.retryDelayMs) || 350));
            var assetKeys = transactionAssetKeys();
            var priorActiveBuildId = '';
            var completed = 0;
            var reused = 0;
            var resumed = 0;
            var downloaded = 0;

            return Promise.all([readStateFresh(), detectLegacyActiveBuild()]).then(function (values) {
                var state = values[0];
                priorActiveBuildId = state.activeBuildId || values[1] || '';
                return mutateState(function (next) {
                    next.activeBuildId = next.activeBuildId || priorActiveBuildId;
                    next.lastKnownGoodBuildId = next.lastKnownGoodBuildId || next.activeBuildId;
                    next.candidateBuildId = buildId;
                    next.phase = 'installing';
                    next.totalAssets = assetKeys.length;
                    next.verifiedAssets = 0;
                    next.reusedAssets = 0;
                    next.resumedAssets = 0;
                    next.downloadedAssets = 0;
                    next.lastError = null;
                    return appendHistory(next, 'install-started', {
                        buildId: buildId,
                        previousBuildId: next.activeBuildId,
                        totalAssets: assetKeys.length
                    });
                });
            }).then(function () {
                return cachesApi.open(buildCacheName);
            }).then(function (cache) {
                return cache.delete(markerRequest(buildId)).catch(function () { return false; }).then(function () {
                    return cache;
                });
            }).then(function (cache) {
                var nextIndex = 0;
                var stopped = false;
                var firstError = null;
                var worker = function () {
                    if (stopped || nextIndex >= assetKeys.length) return Promise.resolve();
                    var assetKey = assetKeys[nextIndex];
                    nextIndex += 1;
                    return installAsset(
                        cache,
                        assetKey,
                        priorActiveBuildId,
                        maxAttempts,
                        retryDelayMs
                    ).then(function (source) {
                        completed += 1;
                        if (source === 'reused') reused += 1;
                        else if (source === 'resumed') resumed += 1;
                        else downloaded += 1;
                        return worker();
                    }).catch(function (error) {
                        stopped = true;
                        firstError = firstError || error;
                    });
                };
                return Promise.all(Array.from({ length: Math.min(concurrency, assetKeys.length) }, worker)).then(function () {
                    if (firstError) throw firstError;
                    var marker = {
                        schema: 1,
                        buildId: buildId,
                        verifiedAssets: completed,
                        totalAssets: assetKeys.length,
                        reusedAssets: reused,
                        resumedAssets: resumed,
                        downloadedAssets: downloaded,
                        verifiedAt: now()
                    };
                    return cache.put(markerRequest(buildId), new ResponseCtor(JSON.stringify(marker), {
                        status: 200,
                        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
                    })).then(function () { return marker; });
                });
            }).then(function (marker) {
                return mutateState(function (state) {
                    state.phase = 'ready';
                    state.candidateBuildId = buildId;
                    state.verifiedAssets = marker.verifiedAssets;
                    state.totalAssets = marker.totalAssets;
                    state.reusedAssets = marker.reusedAssets;
                    state.resumedAssets = marker.resumedAssets;
                    state.downloadedAssets = marker.downloadedAssets;
                    state.installedAt = marker.verifiedAt;
                    state.lastError = null;
                    return appendHistory(state, 'candidate-ready', marker);
                });
            }).then(function (state) {
                notify('upgrade-ready', statusDetails(state));
                return state;
            }).catch(function (error) {
                var normalized = normalizeError(error, 'install');
                return cachesApi.open(buildCacheName).then(function (cache) {
                    return cache.delete(markerRequest(buildId));
                }).catch(function () { return false; }).then(function () {
                    return mutateState(function (state) {
                        state.phase = 'failed';
                        state.candidateBuildId = '';
                        state.failedBuildId = buildId;
                        state.verifiedAssets = completed;
                        state.reusedAssets = reused;
                        state.resumedAssets = resumed;
                        state.downloadedAssets = downloaded;
                        state.lastError = normalized;
                        return appendHistory(state, 'install-failed', {
                            buildId: buildId,
                            verifiedAssets: completed,
                            totalAssets: assetKeys.length,
                            error: normalized
                        });
                    });
                }).then(function (state) {
                    notify('upgrade-failed', statusDetails(state));
                    throw error;
                });
            });
        }

        function hasVerifiedMarker(targetBuildId) {
            if (!targetBuildId) return Promise.resolve(false);
            return cachesApi.open(cacheNameForBuild(targetBuildId)).then(function (cache) {
                return cache.match(markerRequest(targetBuildId));
            }).then(function (response) {
                if (!response) return false;
                return response.json().then(function (marker) {
                    return !!(marker && marker.buildId === targetBuildId && marker.verifiedAssets === marker.totalAssets);
                }, function () { return false; });
            }).catch(function () { return false; });
        }

        function pruneClientBuilds(clientBuilds) {
            var cutoff = now() - (24 * 60 * 60 * 1000);
            var entries = Object.keys(clientBuilds || {}).map(function (clientId) {
                return [clientId, clientBuilds[clientId]];
            }).filter(function (entry) {
                return entry[1] && Number(entry[1].seenAt || 0) >= cutoff;
            }).sort(function (left, right) {
                return Number(right[1].seenAt || 0) - Number(left[1].seenAt || 0);
            }).slice(0, 100);
            var result = {};
            entries.forEach(function (entry) { result[entry[0]] = entry[1]; });
            return result;
        }

        function cleanupBuildCaches(state, cleanupOptions) {
            var cleanup = cleanupOptions || {};
            var keep = {};
            keep[metadataCacheName] = true;
            if (!cleanup.dropRuntime) keep[runtimeCacheName] = true;
            keep[buildCacheName] = true;
            if (state.activeBuildId) keep[cacheNameForBuild(state.activeBuildId)] = true;
            if (state.previousBuildId) keep[cacheNameForBuild(state.previousBuildId)] = true;
            if (state.lastKnownGoodBuildId) keep[cacheNameForBuild(state.lastKnownGoodBuildId)] = true;
            if (state.candidateBuildId) keep[cacheNameForBuild(state.candidateBuildId)] = true;
            Object.keys(state.clientBuilds || {}).forEach(function (clientId) {
                var binding = state.clientBuilds[clientId];
                if (binding && binding.buildId) keep[cacheNameForBuild(binding.buildId)] = true;
            });
            return cachesApi.keys().then(function (names) {
                return readStateFresh().then(function (latest) {
                    // An older worker may finish housekeeping after a newer
                    // candidate has been installed. Never delete its caches.
                    [latest.activeBuildId, latest.previousBuildId, latest.lastKnownGoodBuildId,
                        latest.candidateBuildId].forEach(function (id) {
                        if (id) keep[cacheNameForBuild(id)] = true;
                    });
                    Object.keys(latest.clientBuilds || {}).forEach(function (clientId) {
                        var binding = latest.clientBuilds[clientId];
                        if (binding && binding.buildId) keep[cacheNameForBuild(binding.buildId)] = true;
                    });
                    return names;
                });
            }).then(function (names) {
                return Promise.all((names || []).map(function (name) {
                    if (name.indexOf(cachePrefix) !== 0 || keep[name]) {
                        return { name: name, deleted: false };
                    }
                    return cachesApi.delete(name).then(function (deleted) {
                        return { name: name, deleted: !!deleted };
                    });
                })).then(function (results) {
                    return {
                        deletedCaches: results.filter(function (entry) {
                            return entry.deleted;
                        }).map(function (entry) {
                            return entry.name;
                        }),
                        keptCaches: Object.keys(keep),
                        managedCaches: results.filter(function (entry) {
                            return entry.name.indexOf(cachePrefix) === 0;
                        }).map(function (entry) {
                            return entry.name;
                        })
                    };
                });
            });
        }

        function runtimeCacheErrorDetails(error) {
            return {
                name: String(error && error.name || ''),
                message: String(error && error.message || error || 'Runtime cache failure').slice(0, 500)
            };
        }

        function configureRuntimeCache(configInput) {
            var config = configInput || {};
            if (isFinite(Number(config.runtimeCacheMaxEntries))) {
                runtimeCacheMaxEntries = Math.max(32, Math.floor(Number(config.runtimeCacheMaxEntries)));
            }
            if (isFinite(Number(config.runtimeCacheTargetEntries))) {
                runtimeCacheTargetEntries = Math.max(16, Math.min(
                    runtimeCacheMaxEntries,
                    Math.floor(Number(config.runtimeCacheTargetEntries))
                ));
            } else {
                runtimeCacheTargetEntries = Math.min(runtimeCacheTargetEntries, runtimeCacheMaxEntries);
            }
            if (isFinite(Number(config.runtimeCacheMaintenanceEvery))) {
                runtimeCacheMaintenanceEvery = Math.max(1, Math.floor(Number(config.runtimeCacheMaintenanceEvery)));
            }
            var previousMaxBytes = runtimeCacheMaxBytes;
            if (isFinite(Number(config.runtimeCacheMaxBytes))) {
                runtimeCacheMaxBytes = Math.max(0, Math.floor(Number(config.runtimeCacheMaxBytes)));
            }
            if (runtimeCacheMaxBytes > 0 && isFinite(Number(config.runtimeCacheTargetBytes))) {
                runtimeCacheTargetBytes = Math.max(0, Math.min(
                    runtimeCacheMaxBytes,
                    Math.floor(Number(config.runtimeCacheTargetBytes))
                ));
            } else if (runtimeCacheMaxBytes > 0) {
                runtimeCacheTargetBytes = Math.min(
                    runtimeCacheMaxBytes,
                    runtimeCacheTargetBytes > 0
                        ? runtimeCacheTargetBytes
                        : Math.floor(runtimeCacheMaxBytes * 0.75)
                );
            } else {
                runtimeCacheTargetBytes = 0;
            }
            if (previousMaxBytes !== runtimeCacheMaxBytes) runtimeCacheByteIndex = null;
            return {
                runtimeCacheMaxEntries: runtimeCacheMaxEntries,
                runtimeCacheTargetEntries: runtimeCacheTargetEntries,
                runtimeCacheMaintenanceEvery: runtimeCacheMaintenanceEvery,
                runtimeCacheMaxBytes: runtimeCacheMaxBytes,
                runtimeCacheTargetBytes: runtimeCacheTargetBytes
            };
        }

        function shouldResetRuntimeCache(error) {
            var details = runtimeCacheErrorDetails(error);
            var value = (details.name + ' ' + details.message).toLowerCase();
            return value.indexOf('operation too large') !== -1 ||
                value.indexOf('quota') !== -1 ||
                value.indexOf('exceeded') !== -1 ||
                value.indexOf('cache storage') !== -1;
        }

        function handleRuntimeCacheError(error, reason) {
            var details = runtimeCacheErrorDetails(error);
            var reset = shouldResetRuntimeCache(error);
            var operation = reset
                ? cachesApi.delete(runtimeCacheName).catch(function () { return false; })
                : Promise.resolve(false);
            return operation.then(function (deleted) {
                if (reset) runtimeCacheByteIndex = null;
                var result = {
                    recovered: !!(reset && deleted),
                    reset: reset,
                    deleted: !!deleted,
                    reason: String(reason || 'runtime-cache-error'),
                    error: details
                };
                notify(reset ? 'runtime-cache-reset' : 'runtime-cache-error', result);
                return result;
            });
        }

        function deleteRuntimeEntries(cache, requests) {
            var pending = Array.isArray(requests) ? requests.slice() : [];
            var deleted = 0;
            var chain = Promise.resolve();
            while (pending.length) {
                (function (batch) {
                    chain = chain.then(function () {
                        return Promise.all(batch.map(function (request) {
                            return cache.delete(request).then(function (removed) {
                                if (removed) deleted += 1;
                                return removed;
                            }).catch(function () { return false; });
                        }));
                    });
                })(pending.splice(0, 8));
            }
            return chain.then(function () { return deleted; });
        }

        function runtimeCacheRequestKey(request) {
            return String(request && request.url || request || '');
        }

        function runtimeCacheResponseBytes(response) {
            if (!response || !response.headers || typeof response.headers.get !== 'function') return null;
            var raw = response.headers.get('x-vellum-runtime-cache-bytes');
            if (raw == null || raw === '') raw = response.headers.get('content-length');
            if (raw == null || raw === '') return null;
            var size = Number(raw);
            return isFinite(size) && size >= 0 ? Math.floor(size) : null;
        }

        function inspectRuntimeCacheEntries(cache, requests) {
            var pending = Array.isArray(requests) ? requests.slice() : [];
            var inspected = [];
            var chain = Promise.resolve();
            while (pending.length) {
                (function (batch) {
                    chain = chain.then(function () {
                        return Promise.all(batch.map(function (request) {
                            return cache.match(request).then(function (response) {
                                var size = runtimeCacheResponseBytes(response);
                                return {
                                    request: request,
                                    key: runtimeCacheRequestKey(request),
                                    size: size,
                                    knownSize: size !== null
                                };
                            }).catch(function () {
                                return {
                                    request: request,
                                    key: runtimeCacheRequestKey(request),
                                    size: null,
                                    knownSize: false
                                };
                            });
                        })).then(function (entries) {
                            inspected = inspected.concat(entries);
                        });
                    });
                })(pending.splice(0, 8));
            }
            return chain.then(function () { return inspected; });
        }

        function setRuntimeCacheByteIndex(entries) {
            var sizes = Object.create(null);
            var totalBytes = 0;
            (entries || []).forEach(function (entry) {
                if (!entry || !entry.knownSize) return;
                sizes[entry.key] = entry.size;
                totalBytes += entry.size;
            });
            runtimeCacheByteIndex = {
                sizes: sizes,
                entries: (entries || []).length,
                totalBytes: totalBytes,
                scannedAt: now()
            };
            return runtimeCacheByteIndex;
        }

        function applyRuntimeCacheWriteToIndex(write) {
            if (!runtimeCacheByteIndex || !write) return false;
            var key = String(write.key || '');
            var size = Number(write.size);
            if (!key || !isFinite(size) || size < 0) {
                runtimeCacheByteIndex = null;
                return false;
            }
            size = Math.floor(size);
            var previous = runtimeCacheByteIndex.sizes[key];
            if (isFinite(Number(previous))) {
                runtimeCacheByteIndex.totalBytes -= Number(previous);
            } else {
                runtimeCacheByteIndex.entries += 1;
            }
            runtimeCacheByteIndex.sizes[key] = size;
            runtimeCacheByteIndex.totalBytes += size;
            return true;
        }

        function boundedCacheHousekeeping(operation, reason) {
            if (typeof root.setTimeout !== 'function') return operation;
            var timer;
            var deadline = new Promise(function (resolve) {
                timer = root.setTimeout(function () {
                    var result = { deferred: true, reason: reason, timeoutMs: runtimeCacheMaintenanceTimeoutMs };
                    notify('runtime-cache-maintenance-deferred', result);
                    resolve(result);
                }, runtimeCacheMaintenanceTimeoutMs);
            });
            return Promise.race([operation, deadline]).finally(function () {
                if (typeof root.clearTimeout === 'function') root.clearTimeout(timer);
            });
        }

        function maintainRuntimeCache(maintenanceOptions) {
            var maintenance = maintenanceOptions || {};
            if (maintenance.recordWrite) runtimeCacheWrites += 1;
            var maxEntries = Math.max(1, Math.floor(Number(maintenance.maxEntries) || runtimeCacheMaxEntries));
            var targetEntries = Math.max(0, Math.min(
                maxEntries,
                Math.floor(Number(maintenance.targetEntries) || runtimeCacheTargetEntries)
            ));
            var configuredMaxBytes = Number(maintenance.maxBytes);
            var maxBytes = isFinite(configuredMaxBytes)
                ? Math.max(0, Math.floor(configuredMaxBytes))
                : runtimeCacheMaxBytes;
            var configuredTargetBytes = Number(maintenance.targetBytes);
            var targetBytes = maxBytes > 0
                ? Math.max(0, Math.min(
                    maxBytes,
                    isFinite(configuredTargetBytes)
                        ? Math.floor(configuredTargetBytes)
                        : runtimeCacheTargetBytes
                ))
                : 0;
            if (maxBytes > 0 && maintenance.recordWrite && runtimeCacheByteIndex) {
                applyRuntimeCacheWriteToIndex(maintenance.write);
            }
            var indexedLimitExceeded = !!(runtimeCacheByteIndex && (
                runtimeCacheByteIndex.entries > maxEntries ||
                (maxBytes > 0 && runtimeCacheByteIndex.totalBytes > maxBytes)
            ));
            var byteIndexRequired = maxBytes > 0 && !runtimeCacheByteIndex;
            if (!maintenance.force && !indexedLimitExceeded && !byteIndexRequired &&
                runtimeCacheWrites < runtimeCacheMaintenanceEvery) {
                return Promise.resolve({
                    skipped: true,
                    writes: runtimeCacheWrites,
                    entries: runtimeCacheByteIndex ? runtimeCacheByteIndex.entries : null,
                    totalBytes: runtimeCacheByteIndex ? runtimeCacheByteIndex.totalBytes : null,
                    maxBytes: maxBytes
                });
            }
            if (runtimeCacheMaintenancePromise) {
                pendingRuntimeCacheMaintenance = Object.assign({}, maintenance, {
                    force: true, recordWrite: false, write: null
                });
                return boundedCacheHousekeeping(runtimeCacheMaintenancePromise, 'runtime-cache-existing');
            }
            runtimeCacheWrites = 0;
            runtimeCacheMaintenancePromise = cachesApi.open(runtimeCacheName).then(function (cache) {
                return cache.keys().then(function (requests) {
                    var entries = Array.isArray(requests) ? requests : [];
                    if (maxBytes <= 0) {
                        runtimeCacheByteIndex = null;
                        if (entries.length <= maxEntries) {
                            return { checked: entries.length, deleted: 0, maxEntries: maxEntries, maxBytes: 0 };
                        }
                        var countRemove = Math.max(0, entries.length - targetEntries);
                        return deleteRuntimeEntries(cache, entries.slice(0, countRemove)).then(function (deleted) {
                            var countResult = {
                                checked: entries.length,
                                deleted: deleted,
                                remaining: Math.max(0, entries.length - deleted),
                                maxEntries: maxEntries,
                                targetEntries: targetEntries,
                                maxBytes: 0
                            };
                            notify('runtime-cache-trimmed', countResult);
                            return countResult;
                        });
                    }
                    return inspectRuntimeCacheEntries(cache, entries).then(function (inspected) {
                        var unknown = inspected.filter(function (entry) { return !entry.knownSize; });
                        var known = inspected.filter(function (entry) { return entry.knownSize; });
                        var totalBytes = known.reduce(function (total, entry) { return total + entry.size; }, 0);
                        var overEntryLimit = inspected.length > maxEntries;
                        var overByteLimit = totalBytes > maxBytes;
                        var desiredEntries = overEntryLimit ? targetEntries : maxEntries;
                        var desiredBytes = overByteLimit ? targetBytes : maxBytes;
                        var remove = unknown.slice();
                        var remaining = known.slice();
                        var remainingBytes = totalBytes;
                        while (remaining.length && (
                            remaining.length > desiredEntries || remainingBytes > desiredBytes
                        )) {
                            var oldest = remaining.shift();
                            remove.push(oldest);
                            remainingBytes = Math.max(0, remainingBytes - oldest.size);
                        }
                        if (!remove.length) {
                            setRuntimeCacheByteIndex(remaining);
                            return {
                                checked: inspected.length,
                                checkedBytes: totalBytes,
                                unknownSize: 0,
                                deleted: 0,
                                remaining: remaining.length,
                                remainingBytes: remainingBytes,
                                maxEntries: maxEntries,
                                targetEntries: targetEntries,
                                maxBytes: maxBytes,
                                targetBytes: targetBytes
                            };
                        }
                        return deleteRuntimeEntries(cache, remove.map(function (entry) {
                            return entry.request;
                        })).then(function (deleted) {
                            if (deleted === remove.length) setRuntimeCacheByteIndex(remaining);
                            else runtimeCacheByteIndex = null;
                            var result = {
                                checked: inspected.length,
                                checkedBytes: totalBytes,
                                unknownSize: unknown.length,
                                deleted: deleted,
                                remaining: Math.max(0, inspected.length - deleted),
                                remainingBytes: deleted === remove.length ? remainingBytes : null,
                                maxEntries: maxEntries,
                                targetEntries: targetEntries,
                                maxBytes: maxBytes,
                                targetBytes: targetBytes
                            };
                            notify('runtime-cache-trimmed', result);
                            return result;
                        });
                    });
                });
            }).catch(function (error) {
                return handleRuntimeCacheError(error, 'runtime-cache-maintenance');
            }).finally(function () {
                runtimeCacheMaintenancePromise = null;
                var pending = pendingRuntimeCacheMaintenance;
                pendingRuntimeCacheMaintenance = null;
                if (pending) maintainRuntimeCache(pending).catch(function () {});
            });
            return boundedCacheHousekeeping(runtimeCacheMaintenancePromise, 'runtime-cache-scan');
        }

        function trimRegenerableCaches() {
            // Delete the known runtime cache before enumerating CacheStorage.
            // Chromium can reject caches.keys() with "Operation too large" on
            // bloated origins, while deleting a cache by its exact name still
            // works and releases the bulk of the regenerable data.
            return cachesApi.delete(runtimeCacheName).catch(function () {
                return false;
            }).then(function (runtimeDeleted) {
                return readStateFresh().then(function (state) {
                state = normalizeState(state);
                return cleanupBuildCaches(state, { dropRuntime: true }).catch(function (error) {
                    return {
                        deletedCaches: [],
                        keptCaches: [],
                        managedCaches: [],
                        error: runtimeCacheErrorDetails(error)
                    };
                }).then(function (cleanup) {
                    runtimeCacheByteIndex = null;
                    var deletedCaches = Array.isArray(cleanup.deletedCaches)
                        ? cleanup.deletedCaches.slice()
                        : [];
                    if (runtimeDeleted && deletedCaches.indexOf(runtimeCacheName) === -1) {
                        deletedCaches.unshift(runtimeCacheName);
                    }
                    return {
                        cleanup: Object.assign({}, cleanup, {
                            deletedCaches: deletedCaches,
                            runtimeCacheName: runtimeCacheName,
                            runtimeCacheDeleted: !!runtimeDeleted
                        }),
                        status: statusDetails(state)
                    };
                });
                });
            });
        }

        function failActivationRequest(error) {
            var normalized = normalizeError(error, 'activation-request');
            return mutateState(function (state) {
                if (state.candidateBuildId !== buildId) return state;
                state.phase = 'failed';
                state.failedBuildId = buildId;
                state.lastError = normalized;
                return appendHistory(state, 'activation-request-failed', {
                    buildId: buildId, error: normalized
                });
            }).then(function (state) {
                if (state.phase === 'failed' && state.failedBuildId === buildId) {
                    notify('upgrade-failed', statusDetails(state));
                }
                return state;
            });
        }

        function activate(existingClientIds) {
            var clientIds = Array.isArray(existingClientIds) ? existingClientIds.filter(Boolean) : [];
            return Promise.all([readStateFresh(), hasVerifiedMarker(buildId)]).then(function (values) {
                var state = values[0];
                var verified = values[1];
                if (!verified || (state.candidateBuildId !== buildId && state.activeBuildId !== buildId)) {
                    throw createUpgradeError('CANDIDATE_NOT_VERIFIED', 'Refusing to activate an unverified candidate cache', {
                        stage: 'activate',
                        expected: buildId,
                        actual: state.candidateBuildId || state.activeBuildId || 'none'
                    });
                }
                var previousBuildId = state.activeBuildId && state.activeBuildId !== buildId
                    ? state.activeBuildId
                    : (state.previousBuildId || '');
                return mutateState(function (next) {
                    next.previousBuildId = previousBuildId;
                    next.lastKnownGoodBuildId = next.lastKnownGoodBuildId || previousBuildId;
                    next.activeBuildId = buildId;
                    next.candidateBuildId = '';
                    next.failedBuildId = '';
                    next.phase = 'active-pending-health';
                    next.activatedAt = now();
                    next.lastError = null;
                    next.clientBuilds = pruneClientBuilds(next.clientBuilds);
                    clientIds.forEach(function (clientId) {
                        var existingBinding = next.clientBuilds[clientId];
                        next.clientBuilds[clientId] = {
                            buildId: String(existingBinding && existingBinding.buildId || previousBuildId || buildId),
                            seenAt: now()
                        };
                    });
                    return appendHistory(next, 'activated', {
                        buildId: buildId,
                        previousBuildId: previousBuildId,
                        clientCount: clientIds.length
                    });
                });
            }).then(function (state) {
                notify('upgrade-activation-committed', statusDetails(state));
                return state;
            }).catch(function (error) {
                var normalized = normalizeError(error, 'activate');
                return mutateState(function (state) {
                    state.phase = 'failed';
                    state.failedBuildId = buildId;
                    state.lastError = normalized;
                    return appendHistory(state, 'activation-failed', {
                        buildId: buildId,
                        error: normalized
                    });
                }).then(function (state) {
                    notify('upgrade-failed', statusDetails(state));
                    throw error;
                });
            });
        }

        function cacheExistsForBuild(targetBuildId) {
            if (!targetBuildId) return Promise.resolve(false);
            if (typeof cachesApi.has === 'function') {
                return cachesApi.has(cacheNameForBuild(targetBuildId)).catch(function () { return false; });
            }
            return cachesApi.keys().then(function (names) {
                return (names || []).indexOf(cacheNameForBuild(targetBuildId)) !== -1;
            }).catch(function () { return false; });
        }

        function markClientBuild(clientId, clientBuildId) {
            clientId = String(clientId || '');
            clientBuildId = String(clientBuildId || '');
            if (!clientId || !clientBuildId) return Promise.resolve(null);
            return cacheExistsForBuild(clientBuildId).then(function (exists) {
                if (!exists) return null;
                return mutateState(function (state) {
                    state.clientBuilds = pruneClientBuilds(state.clientBuilds);
                    state.clientBuilds[clientId] = { buildId: clientBuildId, seenAt: now() };
                    return state;
                });
            });
        }

        function markHealthy(clientBuildId, clientId) {
            clientBuildId = String(clientBuildId || '');
            return mutateState(function (state) {
                if (clientId && clientBuildId) {
                    state.clientBuilds = pruneClientBuilds(state.clientBuilds);
                    state.clientBuilds[String(clientId)] = { buildId: clientBuildId, seenAt: now() };
                }
                if (clientBuildId !== state.activeBuildId) return state;
                var recoveredBuild = String(state.phase || '').indexOf('rolled-back') === 0;
                state.phase = recoveredBuild ? 'rolled-back-healthy' : 'healthy';
                state.lastKnownGoodBuildId = clientBuildId;
                state.healthyAt = now();
                if (!recoveredBuild) state.lastError = null;
                return appendHistory(state, recoveredBuild ? 'rollback-client-healthy' : 'client-healthy', {
                    buildId: clientBuildId,
                    clientId: String(clientId || '')
                });
            }).then(function (state) {
                notify('upgrade-healthy', statusDetails(state));
                // Cache deletion can be slow when several large builds have
                // accumulated. Do it after activation and client health have
                // been established so housekeeping cannot hold the worker in
                // the "activating" state.
                var housekeeping = maintainRuntimeCache({ force: true }).then(function () {
                    return cleanupBuildCaches(state);
                });
                return boundedCacheHousekeeping(housekeeping, 'healthy-cache-cleanup').then(function () {
                    return state;
                }, function (error) {
                    notify('upgrade-cache-cleanup-failed', Object.assign(statusDetails(state), {
                        cleanupError: normalizeError(error, 'cleanup')
                    }));
                    return state;
                });
            });
        }

        function rollback(reason, details) {
            var rollbackReason = String(reason || 'manual');
            var targetBuildId = '';
            var failedBuildId = '';
            return readStateFresh().then(function (state) {
                failedBuildId = state.activeBuildId || buildId;
                var candidates = [state.previousBuildId, state.lastKnownGoodBuildId];
                targetBuildId = candidates.map(String).filter(function (candidate, index, values) {
                    return !!candidate &&
                        candidate !== state.activeBuildId &&
                        candidate !== state.failedBuildId &&
                        values.indexOf(candidate) === index;
                })[0] || '';
                return cacheExistsForBuild(targetBuildId).then(function (exists) {
                    if (!exists) {
                        throw createUpgradeError('ROLLBACK_CACHE_MISSING', 'No verified previous cache is available', {
                            stage: 'rollback',
                            expected: targetBuildId || 'previous build',
                            actual: 'missing'
                        });
                    }
                    return mutateState(function (next) {
                        next.activeBuildId = targetBuildId;
                        next.previousBuildId = failedBuildId;
                        next.failedBuildId = failedBuildId;
                        next.phase = 'rolled-back';
                        next.rolledBackAt = now();
                        next.lastError = details && details.error ? normalizeError(details.error, 'runtime') : {
                            stage: 'rollback',
                            code: 'ROLLBACK_REQUESTED',
                            message: rollbackReason,
                            asset: String(details && details.asset || ''),
                            expected: '',
                            actual: '',
                            at: now()
                        };
                        return appendHistory(next, 'rolled-back', {
                            buildId: targetBuildId,
                            failedBuildId: failedBuildId,
                            reason: rollbackReason,
                            details: details || {}
                        });
                    });
                });
            }).then(function (state) {
                notify('upgrade-rolled-back', statusDetails(state));
                return state;
            }).catch(function (error) {
                var normalized = normalizeError(error, 'rollback');
                return mutateState(function (state) {
                    state.lastError = normalized;
                    return appendHistory(state, 'rollback-failed', {
                        buildId: state.activeBuildId,
                        error: normalized
                    });
                }).then(function (state) {
                    notify('upgrade-rollback-failed', statusDetails(state));
                    throw error;
                });
            });
        }

        function retryCurrentBuild() {
            return Promise.all([readStateFresh(), hasVerifiedMarker(buildId)]).then(function (values) {
                var state = values[0];
                if (!values[1]) {
                    throw createUpgradeError('RETRY_CACHE_INVALID', 'The failed build cache is not complete', {
                        stage: 'retry',
                        expected: buildId,
                        actual: 'missing marker'
                    });
                }
                return mutateState(function (next) {
                    var rollbackBuildId = next.activeBuildId;
                    next.previousBuildId = rollbackBuildId;
                    next.activeBuildId = buildId;
                    next.failedBuildId = '';
                    next.phase = 'active-pending-health';
                    next.activatedAt = now();
                    next.lastError = null;
                    return appendHistory(next, 'retry-activated', {
                        buildId: buildId,
                        previousBuildId: rollbackBuildId
                    });
                });
            }).then(function (state) {
                notify('upgrade-retry-ready', statusDetails(state));
                return state;
            });
        }

        function assetKeyForUrl(urlInput) {
            var parsed;
            try {
                parsed = new URL(String(urlInput && urlInput.url || urlInput || ''), scopeUrl);
            } catch (_error) {
                return '';
            }
            if (parsed.origin !== scopeUrl.origin || parsed.pathname.indexOf(scopeUrl.pathname) !== 0) return '';
            var relative = parsed.pathname.slice(scopeUrl.pathname.length).replace(/^\/+/, '');
            if (!relative) return 'index.html';
            try {
                relative = relative.split('/').map(function (segment) { return decodeURIComponent(segment); }).join('/');
            } catch (_error) {}
            return relative || 'index.html';
        }

        function selectedBuildForClient(state, clientId, navigation) {
            if (navigation) return state.activeBuildId || buildId;
            var binding = clientId && state.clientBuilds && state.clientBuilds[clientId];
            return String(binding && binding.buildId || state.activeBuildId || buildId);
        }

        function matchLegacyRequest(cache, request, assetKey) {
            return cache.match(request, { ignoreSearch: true }).then(function (response) {
                if (response) return response;
                return cache.match(new RequestCtor(new URL(assetKey, scopeUrl).href), { ignoreSearch: true });
            }).then(function (response) {
                if (response || assetKey !== 'index.html') return response;
                return cache.match(new RequestCtor(scopeUrl.href), { ignoreSearch: true });
            });
        }

        function matchPinned(request, clientId, navigation) {
            var assetKey = assetKeyForUrl(request);
            if (!assetKey) return Promise.resolve({ response: null, assetKey: '', buildId: '', activeBuildId: '' });
            var managed = !!managedAssetKeys[assetKey];
            var stateReady = navigation ? readStateFresh().then(function (state) {
                stateValue = state;
                return state;
            }) : readState();
            return stateReady.then(function (state) {
                var selectedBuildId = selectedBuildForClient(state, String(clientId || ''), !!navigation);
                var cacheName = cacheNameForBuild(selectedBuildId);
                if (!cacheName) {
                    return { response: null, assetKey: assetKey, buildId: selectedBuildId, activeBuildId: state.activeBuildId, managed: managed };
                }
                return cachesApi.open(cacheName).then(function (cache) {
                    return cache.match(candidateRequest(selectedBuildId, assetKey)).then(function (response) {
                        if (response) return response;
                        return matchLegacyRequest(cache, request, assetKey);
                    });
                }).then(function (response) {
                    // Browser navigations reject redirected cached responses in manual redirect mode.
                    if (response && navigation && response.redirected) {
                        response = new ResponseCtor(response.body, {
                            status: response.status,
                            statusText: response.statusText,
                            headers: response.headers
                        });
                    }
                    return {
                        response: response || null,
                        assetKey: assetKey,
                        buildId: selectedBuildId,
                        activeBuildId: state.activeBuildId,
                        previousBuildId: state.previousBuildId,
                        cacheName: cacheName,
                        managed: managed
                    };
                });
            });
        }

        function handlePinnedMiss(matchResult) {
            var result = matchResult || {};
            var error = createUpgradeError('ACTIVE_CACHE_MISS', 'The selected build cache is missing a static asset', {
                stage: 'runtime',
                asset: result.assetKey || '',
                expected: result.buildId || '',
                actual: 'cache miss'
            });
            if (result.buildId && result.buildId === result.activeBuildId && result.previousBuildId) {
                return cachesApi.open(cacheNameForBuild(result.buildId)).then(function (cache) {
                    return cache.delete(markerRequest(result.buildId));
                }).catch(function () {
                    return false;
                }).then(function () {
                    return rollback('active-cache-miss', {
                        asset: result.assetKey || '',
                        error: error
                    });
                }).then(function (state) {
                    return { rolledBack: true, state: state, error: normalizeError(error, 'runtime') };
                });
            }
            return mutateState(function (state) {
                state.lastError = normalizeError(error, 'runtime');
                return appendHistory(state, 'cache-miss', {
                    buildId: result.buildId || '',
                    asset: result.assetKey || ''
                });
            }).then(function (state) {
                notify('upgrade-cache-error', statusDetails(state));
                return { rolledBack: false, state: state, error: normalizeError(error, 'runtime') };
            });
        }

        function statusDetails(state) {
            state = normalizeState(state || stateValue || {});
            return {
                runtimeVersion: RUNTIME_VERSION,
                currentWorkerBuildId: buildId,
                stateCoordination: stateLocks && typeof stateLocks.request === 'function' ? 'web-locks' : 'worker-local',
                phase: state.phase,
                activeBuildId: state.activeBuildId,
                previousBuildId: state.previousBuildId,
                lastKnownGoodBuildId: state.lastKnownGoodBuildId,
                candidateBuildId: state.candidateBuildId,
                failedBuildId: state.failedBuildId,
                verifiedAssets: state.verifiedAssets,
                totalAssets: state.totalAssets,
                reusedAssets: state.reusedAssets,
                resumedAssets: state.resumedAssets || 0,
                downloadedAssets: state.downloadedAssets,
                installedAt: state.installedAt,
                activatedAt: state.activatedAt,
                healthyAt: state.healthyAt,
                rolledBackAt: state.rolledBackAt,
                updatedAt: state.updatedAt,
                lastError: state.lastError,
                lastEvent: state.lastEvent,
                history: state.history.slice(-10),
                buildCacheName: buildCacheName,
                activeCacheName: cacheNameForBuild(state.activeBuildId),
                previousCacheName: cacheNameForBuild(state.previousBuildId),
                metadataCacheName: metadataCacheName,
                runtimeCacheName: runtimeCacheName,
                runtimeCacheMaxEntries: runtimeCacheMaxEntries,
                runtimeCacheTargetEntries: runtimeCacheTargetEntries,
                runtimeCacheMaintenanceEvery: runtimeCacheMaintenanceEvery,
                runtimeCacheMaxBytes: runtimeCacheMaxBytes,
                runtimeCacheTargetBytes: runtimeCacheTargetBytes
            };
        }

        function getStatus() {
            return readStateFresh().then(function (state) {
                stateValue = state;
                return statusDetails(state);
            });
        }

        function isCandidateReady() {
            return Promise.all([readStateFresh(), hasVerifiedMarker(buildId)]).then(function (values) {
                return !!(values[1] && (
                    values[0].candidateBuildId === buildId || values[0].activeBuildId === buildId
                ));
            });
        }

        return {
            version: RUNTIME_VERSION,
            buildId: buildId,
            buildCacheName: buildCacheName,
            metadataCacheName: metadataCacheName,
            runtimeCacheName: runtimeCacheName,
            install: install,
            activate: activate,
            failActivationRequest: failActivationRequest,
            getStatus: getStatus,
            isCandidateReady: isCandidateReady,
            markClientBuild: markClientBuild,
            markHealthy: markHealthy,
            rollback: rollback,
            retryCurrentBuild: retryCurrentBuild,
            trimRegenerableCaches: trimRegenerableCaches,
            configureRuntimeCache: configureRuntimeCache,
            maintainRuntimeCache: maintainRuntimeCache,
            handleRuntimeCacheError: handleRuntimeCacheError,
            assetKeyForUrl: assetKeyForUrl,
            matchPinned: matchPinned,
            handlePinnedMiss: handlePinnedMiss,
            verifyResponse: verifyResponse,
            transactionAssetKeys: transactionAssetKeys,
            isManagedAsset: function (assetKey) { return !!managedAssetKeys[String(assetKey || '')]; },
            candidateRequest: candidateRequest,
            statusDetails: statusDetails
        };
    }

    root.VellumSwUpgrade = Object.freeze({
        version: RUNTIME_VERSION,
        create: create
    });
})(typeof self !== 'undefined' ? self : globalThis);
