(function (root) {
    'use strict';

    if (root.VellumPiDiagnostics && root.VellumPiDiagnostics.version) return;

    var VERSION = '1.1.0';
    var SCHEMA = 'vellumos-pi-diagnostics-v1';
    var LONG_TASK_LIMIT = 256;
    var MEDIA_EVENT_LIMIT = 512;
    var IFRAME_ENTRY_LIMIT = 120;
    var MEDIA_EVENT_TYPES = [
        'abort', 'canplay', 'canplaythrough', 'durationchange', 'emptied', 'encrypted',
        'ended', 'enterpictureinpicture', 'error', 'leavepictureinpicture', 'loadeddata',
        'loadedmetadata', 'loadstart', 'pause', 'play', 'playing', 'progress',
        'ratechange', 'resize', 'seeked', 'seeking', 'stalled', 'suspend',
        'timeupdate', 'volumechange', 'waiting', 'waitingforkey',
        'webkitbeginfullscreen', 'webkitendfullscreen'
    ];
    var startedAt = Date.now();
    var mediaSequence = 0;
    var longTaskSequence = 0;
    var longTasks = [];
    var mediaEvents = [];
    var mediaEventCounts = Object.create(null);
    var mediaAppCounts = Object.create(null);
    var observedMediaDocuments = typeof WeakSet === 'function' ? new WeakSet() : [];
    var boundMediaFrames = typeof WeakSet === 'function' ? new WeakSet() : [];
    var hostFrameObserver = null;
    var longTaskObserver = null;
    var totals = {
        longTasks: 0,
        longTaskDurationMs: 0,
        worstLongTaskMs: 0,
        discardedLongTasks: 0,
        mediaEvents: 0,
        discardedMediaEvents: 0,
        inaccessibleMediaFrames: 0
    };

    function cleanText(value, maxLength) {
        return String(value == null ? '' : value).trim().substring(0, maxLength || 300);
    }

    function finiteNumber(value, fallback) {
        var number = Number(value);
        return isFinite(number) ? number : (fallback == null ? null : fallback);
    }

    function roundedNumber(value, digits) {
        var number = finiteNumber(value, 0);
        var factor = Math.pow(10, Math.max(0, digits || 0));
        return Math.round(number * factor) / factor;
    }

    function safeClone(value, fallback) {
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (_) {
            return fallback == null ? null : fallback;
        }
    }

    function isoTime(value) {
        try {
            return new Date(value == null ? Date.now() : value).toISOString();
        } catch (_) {
            return '';
        }
    }

    function safeUrl(value) {
        var raw = cleanText(value, 2048);
        if (!raw) return '';
        try {
            var parsed = new root.URL(raw, root.location && root.location.href || undefined);
            if (parsed.protocol === 'blob:') return 'blob:';
            if (parsed.protocol === 'data:') return 'data:';
            if (parsed.protocol === 'about:') return parsed.href;
            if (parsed.origin === 'null') return parsed.protocol;
            return parsed.origin + parsed.pathname;
        } catch (_) {
            return raw.split('#')[0].split('?')[0].substring(0, 500);
        }
    }

    function hasWeakEntry(collection, value) {
        if (!collection || !value) return false;
        if (typeof collection.has === 'function') return collection.has(value);
        return collection.indexOf(value) !== -1;
    }

    function addWeakEntry(collection, value) {
        if (!collection || !value) return;
        if (typeof collection.add === 'function') collection.add(value);
        else if (collection.indexOf(value) === -1) collection.push(value);
    }

    function pushBounded(collection, entry, limit, discardedKey) {
        collection.push(entry);
        if (collection.length <= limit) return;
        collection.splice(0, collection.length - limit);
        totals[discardedKey] += 1;
    }

    function absolutePerformanceTime(startTime) {
        var origin = root.performance && finiteNumber(root.performance.timeOrigin, null);
        if (origin == null && root.performance && typeof root.performance.now === 'function') {
            origin = Date.now() - root.performance.now();
        }
        return (origin == null ? startedAt : origin) + Math.max(0, finiteNumber(startTime, 0));
    }

    function recordLongTask(entry) {
        if (!entry) return;
        var duration = Math.max(0, finiteNumber(entry.duration, 0));
        var startTime = Math.max(0, finiteNumber(entry.startTime, 0));
        totals.longTasks += 1;
        totals.longTaskDurationMs += duration;
        totals.worstLongTaskMs = Math.max(totals.worstLongTaskMs, duration);
        pushBounded(longTasks, {
            sequence: ++longTaskSequence,
            timestamp: isoTime(absolutePerformanceTime(startTime)),
            startTimeMs: roundedNumber(startTime, 2),
            durationMs: roundedNumber(duration, 2),
            name: cleanText(entry.name || 'longtask', 80)
        }, LONG_TASK_LIMIT, 'discardedLongTasks');
    }

    function startLongTaskObserver() {
        if (typeof root.PerformanceObserver !== 'function' && typeof PerformanceObserver !== 'function') return false;
        var Observer = root.PerformanceObserver || PerformanceObserver;
        try {
            longTaskObserver = new Observer(function (list) {
                var entries = list && typeof list.getEntries === 'function' ? list.getEntries() : [];
                for (var index = 0; index < entries.length; index += 1) recordLongTask(entries[index]);
            });
            try {
                longTaskObserver.observe({ type: 'longtask', buffered: true });
            } catch (_) {
                longTaskObserver.observe({ entryTypes: ['longtask'] });
            }
            return true;
        } catch (_) {
            longTaskObserver = null;
            return false;
        }
    }

    function frameSource(frame, inheritedSource) {
        var source = {
            context: 'iframe',
            frameId: cleanText(frame && frame.id, 120),
            frameName: cleanText(frame && frame.name, 120),
            appId: inheritedSource && inheritedSource.appId || '',
            instanceId: inheritedSource && inheritedSource.instanceId || ''
        };
        try {
            var container = frame && frame.closest && frame.closest('[data-app-id], [data-instance-id]');
            if (container) {
                source.appId = cleanText(container.getAttribute('data-app-id'), 160) || source.appId;
                source.instanceId = cleanText(container.getAttribute('data-instance-id'), 160) || source.instanceId;
            }
        } catch (_) {}
        return source;
    }

    function mediaErrorDetails(target) {
        var error = target && target.error;
        if (!error) return null;
        return {
            code: finiteNumber(error.code, 0),
            message: cleanText(error.message, 300)
        };
    }

    function recordMediaEvent(event, sourceInput) {
        var target = event && event.target;
        var tagName = cleanText(target && (target.tagName || target.nodeName), 20).toLowerCase();
        if (tagName === 'source' && target && target.parentElement) {
            var parentTag = cleanText(target.parentElement.tagName || target.parentElement.nodeName, 20).toLowerCase();
            if (parentTag === 'audio' || parentTag === 'video') {
                target = target.parentElement;
                tagName = parentTag;
            }
        }
        if (tagName !== 'audio' && tagName !== 'video') return false;
        var type = cleanText(event && event.type, 80).toLowerCase();
        if (!type) return false;
        var source = sourceInput || { context: 'host', frameId: '', frameName: '', appId: '', instanceId: '' };
        mediaEventCounts[type] = (mediaEventCounts[type] || 0) + 1;
        var appKey = cleanText(source.appId || source.context || 'host', 160) || 'host';
        mediaAppCounts[appKey] = (mediaAppCounts[appKey] || 0) + 1;
        totals.mediaEvents += 1;
        pushBounded(mediaEvents, {
            sequence: ++mediaSequence,
            timestamp: isoTime(Date.now()),
            type: type,
            context: cleanText(source.context || 'host', 40),
            appId: cleanText(source.appId, 160),
            instanceId: cleanText(source.instanceId, 160),
            frameId: cleanText(source.frameId, 120),
            frameName: cleanText(source.frameName, 120),
            element: {
                type: tagName,
                id: cleanText(target.id, 120),
                source: safeUrl(target.currentSrc || target.src || ''),
                currentTimeSeconds: roundedNumber(target.currentTime, 3),
                durationSeconds: finiteNumber(target.duration, null) == null
                    ? null
                    : roundedNumber(target.duration, 3),
                paused: !!target.paused,
                ended: !!target.ended,
                muted: !!target.muted,
                volume: roundedNumber(target.volume, 3),
                playbackRate: roundedNumber(target.playbackRate || 1, 3),
                readyState: finiteNumber(target.readyState, null),
                networkState: finiteNumber(target.networkState, null)
            },
            error: mediaErrorDetails(target)
        }, MEDIA_EVENT_LIMIT, 'discardedMediaEvents');
        return true;
    }

    function attachMediaDocument(doc, source) {
        if (!doc || typeof doc.addEventListener !== 'function' || hasWeakEntry(observedMediaDocuments, doc)) return false;
        addWeakEntry(observedMediaDocuments, doc);
        MEDIA_EVENT_TYPES.forEach(function (type) {
            doc.addEventListener(type, function (event) { recordMediaEvent(event, source); }, true);
        });
        try {
            var nestedFrames = doc.getElementsByTagName ? doc.getElementsByTagName('iframe') : [];
            for (var index = 0; index < nestedFrames.length; index += 1) bindMediaFrame(nestedFrames[index], source);
        } catch (_) {}
        return true;
    }

    function attachMediaFrameDocument(frame, inheritedSource) {
        try {
            var childDocument = frame && frame.contentDocument;
            if (!childDocument) {
                totals.inaccessibleMediaFrames += 1;
                return false;
            }
            return attachMediaDocument(childDocument, frameSource(frame, inheritedSource));
        } catch (_) {
            totals.inaccessibleMediaFrames += 1;
            return false;
        }
    }

    function bindMediaFrame(frame, inheritedSource) {
        if (!frame) return;
        if (!hasWeakEntry(boundMediaFrames, frame)) {
            addWeakEntry(boundMediaFrames, frame);
            if (typeof frame.addEventListener === 'function') {
                frame.addEventListener('load', function () { attachMediaFrameDocument(frame, inheritedSource); });
            }
        }
        attachMediaFrameDocument(frame, inheritedSource);
    }

    function scanHostFrames(node) {
        if (!node) return;
        if (String(node.tagName || '').toLowerCase() === 'iframe') bindMediaFrame(node, null);
        if (!node.querySelectorAll) return;
        var frames = node.querySelectorAll('iframe');
        for (var index = 0; index < frames.length; index += 1) bindMediaFrame(frames[index], null);
    }

    function startMediaObserver() {
        var doc = root.document;
        if (!doc) return;
        attachMediaDocument(doc, { context: 'host', frameId: '', frameName: '', appId: '', instanceId: '' });
        scanHostFrames(doc);
        var MutationObserverConstructor = root.MutationObserver || (typeof MutationObserver === 'function' ? MutationObserver : null);
        if (!MutationObserverConstructor || !doc.documentElement) return;
        try {
            hostFrameObserver = new MutationObserverConstructor(function (mutations) {
                mutations.forEach(function (mutation) {
                    var addedNodes = mutation && mutation.addedNodes || [];
                    for (var index = 0; index < addedNodes.length; index += 1) scanHostFrames(addedNodes[index]);
                });
            });
            hostFrameObserver.observe(doc.documentElement, { childList: true, subtree: true });
        } catch (_) {
            hostFrameObserver = null;
        }
    }

    function getProfile() {
        try {
            if (root.VellumClientProfile && typeof root.VellumClientProfile.getSnapshot === 'function') {
                return root.VellumClientProfile.getSnapshot();
            }
        } catch (_) {}
        return null;
    }

    function collectMemory(profile) {
        var heap = null;
        try {
            if (root.performance && root.performance.memory) {
                heap = {
                    usedBytes: finiteNumber(root.performance.memory.usedJSHeapSize, 0),
                    allocatedBytes: finiteNumber(root.performance.memory.totalJSHeapSize, 0),
                    limitBytes: finiteNumber(root.performance.memory.jsHeapSizeLimit, 0)
                };
            }
        } catch (_) {}
        var signals = profile && profile.signals || {};
        return {
            deviceMemoryGb: finiteNumber(root.navigator && root.navigator.deviceMemory, null) == null
                ? finiteNumber(signals.deviceMemoryGb, null)
                : finiteNumber(root.navigator.deviceMemory, null),
            hardwareConcurrency: finiteNumber(root.navigator && root.navigator.hardwareConcurrency, null) == null
                ? finiteNumber(signals.hardwareConcurrency, null)
                : finiteNumber(root.navigator.hardwareConcurrency, null),
            javascriptHeap: heap,
            userAgentSpecificMemorySupported: !!(root.performance && typeof root.performance.measureUserAgentSpecificMemory === 'function')
        };
    }

    function isFrameVisible(frame) {
        try {
            var style = root.getComputedStyle ? root.getComputedStyle(frame) : null;
            var rect = frame.getBoundingClientRect ? frame.getBoundingClientRect() : null;
            return (!style || (style.display !== 'none' && style.visibility !== 'hidden')) &&
                (!rect || (rect.width > 0 && rect.height > 0));
        } catch (_) {
            return false;
        }
    }

    function collectIframes() {
        var frames = root.document && root.document.getElementsByTagName
            ? Array.prototype.slice.call(root.document.getElementsByTagName('iframe'))
            : [];
        var summary = {
            total: frames.length,
            appFrames: 0,
            visible: 0,
            hidden: 0,
            sameOrigin: 0,
            inaccessible: 0,
            loaded: 0,
            deferredShells: 0,
            hibernatedAppFrames: 0,
            entriesTruncated: Math.max(0, frames.length - IFRAME_ENTRY_LIMIT),
            entries: []
        };
        frames.forEach(function (frame, index) {
            var container = null;
            try { container = frame.closest && frame.closest('[data-app-id], [data-instance-id]'); } catch (_) {}
            var appId = cleanText(container && container.getAttribute('data-app-id'), 160);
            var instanceId = cleanText(container && container.getAttribute('data-instance-id'), 160);
            var loadState = cleanText(container && container.getAttribute('data-vellum-app-load-state'), 40);
            var visible = isFrameVisible(frame);
            var sameOrigin = false;
            var readyState = '';
            try {
                sameOrigin = !!frame.contentDocument;
                readyState = frame.contentDocument && cleanText(frame.contentDocument.readyState, 30) || '';
            } catch (_) {}
            if (appId || instanceId || (frame.classList && frame.classList.contains('app-host-frame'))) summary.appFrames += 1;
            if (visible) summary.visible += 1;
            else summary.hidden += 1;
            if (sameOrigin) summary.sameOrigin += 1;
            else summary.inaccessible += 1;
            if (readyState === 'complete') summary.loaded += 1;
            var rawSrc = cleanText(frame.src || frame.getAttribute && frame.getAttribute('src') || '', 2048);
            var src = safeUrl(rawSrc);
            var deferred = rawSrc === 'about:blank' || src === 'about:blank';
            if (deferred) summary.deferredShells += 1;
            if (loadState === 'hibernated') summary.hibernatedAppFrames += 1;
            if (index >= IFRAME_ENTRY_LIMIT) return;
            summary.entries.push({
                id: cleanText(frame.id, 120),
                name: cleanText(frame.name, 120),
                title: cleanText(frame.title, 200),
                appId: appId,
                instanceId: instanceId,
                source: src,
                visible: visible,
                sameOrigin: sameOrigin,
                readyState: readyState,
                deferredShell: deferred,
                loadState: loadState,
                hibernated: loadState === 'hibernated'
            });
        });
        return summary;
    }

    function numericUsageDetails(value) {
        var result = {};
        if (!value || typeof value !== 'object') return result;
        Object.keys(value).forEach(function (key) {
            var amount = finiteNumber(value[key], null);
            if (amount != null) result[cleanText(key, 80)] = amount;
        });
        return result;
    }

    function storageHealthSummary() {
        var status = null;
        try {
            status = root.storageHealth && typeof root.storageHealth.getStatus === 'function'
                ? root.storageHealth.getStatus()
                : null;
        } catch (_) {}
        if (!status) return null;
        return {
            state: cleanText(status.state, 40),
            mode: cleanText(status.mode, 40),
            reason: cleanText(status.reason, 300),
            readOnly: !!status.readOnly,
            lowStorage: !!status.lowStorage,
            usageBytes: finiteNumber(status.usageBytes, null),
            quotaBytes: finiteNumber(status.quotaBytes, null),
            availableBytes: finiteNumber(status.availableBytes, null),
            availableRatio: finiteNumber(status.availableRatio, null),
            usageDetails: numericUsageDetails(status.usageDetails),
            persistent: status.persistent == null ? null : !!status.persistent,
            remoteAvailable: !!status.remoteAvailable,
            inventoryCheckedAt: finiteNumber(status.inventoryCheckedAt, 0),
            lastCleanup: safeClone(status.lastCleanup, null),
            eviction: safeClone(status.eviction, null),
            lastWriteError: safeClone(status.lastWriteError, null)
        };
    }

    function collectStorage() {
        var storage = root.navigator && root.navigator.storage;
        var estimatePromise = storage && typeof storage.estimate === 'function'
            ? Promise.resolve().then(function () { return storage.estimate(); }).catch(function (error) {
                return { diagnosticError: cleanText(error && error.message || error, 300) };
            })
            : Promise.resolve({ diagnosticError: 'StorageManager.estimate is unavailable.' });
        var persistedPromise = storage && typeof storage.persisted === 'function'
            ? Promise.resolve().then(function () { return storage.persisted(); }).catch(function () { return null; })
            : Promise.resolve(null);
        return Promise.all([estimatePromise, persistedPromise]).then(function (parts) {
            var estimate = parts[0] || {};
            var usage = finiteNumber(estimate.usage, null);
            var quota = finiteNumber(estimate.quota, null);
            var details = numericUsageDetails(estimate.usageDetails);
            return {
                supported: !(estimate.diagnosticError),
                measuredAt: isoTime(Date.now()),
                usageBytes: usage,
                quotaBytes: quota,
                availableBytes: usage == null || quota == null ? null : Math.max(0, quota - usage),
                usageRatio: usage == null || !quota ? null : usage / quota,
                usageDetails: details,
                persisted: parts[1],
                error: cleanText(estimate.diagnosticError, 300),
                health: storageHealthSummary()
            };
        });
    }

    function existingCacheSummary() {
        var snapshot = null;
        try {
            snapshot = root.vellumDiagnostics && typeof root.vellumDiagnostics.getSnapshot === 'function'
                ? root.vellumDiagnostics.getSnapshot().cache
                : null;
        } catch (_) {}
        if (!snapshot) return null;
        return {
            status: cleanText(snapshot.status, 80),
            scannedAt: finiteNumber(snapshot.scannedAt, 0),
            totalBytes: finiteNumber(snapshot.totalBytes, null),
            error: cleanText(snapshot.error, 300),
            caches: Array.isArray(snapshot.caches) ? snapshot.caches.slice(0, 64).map(function (cache) {
                return {
                    name: cleanText(cache && cache.name, 160),
                    entryCount: finiteNumber(cache && cache.entryCount, null),
                    bytes: finiteNumber(cache && cache.bytes, null)
                };
            }) : []
        };
    }

    function collectMedia() {
        var errors = mediaEvents.filter(function (entry) { return entry.type === 'error' || !!entry.error; }).slice(-50);
        return {
            recordingStartedAt: isoTime(startedAt),
            supportedEventTypes: MEDIA_EVENT_TYPES.slice(),
            observedCount: totals.mediaEvents,
            retainedCount: mediaEvents.length,
            discardedCount: totals.discardedMediaEvents,
            inaccessibleFrameAttempts: totals.inaccessibleMediaFrames,
            countsByType: safeClone(mediaEventCounts, {}),
            countsByApp: safeClone(mediaAppCounts, {}),
            recentErrors: safeClone(errors, []),
            recentEvents: safeClone(mediaEvents, [])
        };
    }

    function collectMainThread() {
        var longest = longTasks.slice().sort(function (left, right) {
            return right.durationMs - left.durationMs;
        }).slice(0, 20);
        return {
            observerSupported: !!longTaskObserver,
            recordingStartedAt: isoTime(startedAt),
            observedCount: totals.longTasks,
            retainedCount: longTasks.length,
            discardedCount: totals.discardedLongTasks,
            totalDurationMs: roundedNumber(totals.longTaskDurationMs, 2),
            worstDurationMs: roundedNumber(totals.worstLongTaskMs, 2),
            longestTasks: safeClone(longest, []),
            recentTasks: safeClone(longTasks, [])
        };
    }

    function buildReport() {
        var profile = getProfile();
        return collectStorage().then(function (storage) {
            var cacheBytes = finiteNumber(storage.usageDetails && storage.usageDetails.caches, null);
            var cacheDiagnostic = existingCacheSummary();
            var cacheMeasurement = cacheBytes == null ? 'unavailable' : 'StorageManager.estimate().usageDetails.caches';
            if (cacheBytes == null && cacheDiagnostic && cacheDiagnostic.totalBytes != null) {
                cacheBytes = cacheDiagnostic.totalBytes;
                cacheMeasurement = 'existing VellumOS diagnostic summary';
            }
            var build = root.VELLUM_BUILD || {};
            return {
                schema: SCHEMA,
                schemaVersion: 1,
                moduleVersion: VERSION,
                generatedAt: isoTime(Date.now()),
                sessionStartedAt: isoTime(startedAt),
                build: {
                    id: cleanText(build.id || root.APP_BUILD_ID, 100),
                    version: cleanText(build.version || root.APP_VERSION, 100),
                    buildVersion: cleanText(build.buildVersion || root.APP_BUILD_VERSION, 100)
                },
                page: {
                    origin: cleanText(root.location && root.location.origin, 300),
                    path: cleanText(root.location && root.location.pathname, 500),
                    visibilityState: cleanText(root.document && root.document.visibilityState, 40),
                    online: root.navigator && typeof root.navigator.onLine === 'boolean' ? root.navigator.onLine : null,
                    userAgent: cleanText(root.navigator && root.navigator.userAgent, 1000),
                    platform: cleanText(root.navigator && root.navigator.platform, 120),
                    viewport: {
                        width: finiteNumber(root.innerWidth, null),
                        height: finiteNumber(root.innerHeight, null),
                        devicePixelRatio: finiteNumber(root.devicePixelRatio, null)
                    }
                },
                profile: profile || { mode: 'unknown', constrained: false, reasons: ['profile-unavailable'] },
                ram: collectMemory(profile),
                storage: storage,
                cache: {
                    usageBytes: cacheBytes,
                    measurement: cacheMeasurement,
                    budget: profile && profile.budgets ? {
                        maxEntries: finiteNumber(profile.budgets.runtimeCacheMaxEntries, null),
                        targetEntries: finiteNumber(profile.budgets.runtimeCacheTargetEntries, null),
                        maxResponseBytes: finiteNumber(profile.budgets.runtimeCacheMaxResponseBytes, null),
                        maxBytes: finiteNumber(profile.budgets.runtimeCacheMaxBytes, null),
                        targetBytes: finiteNumber(profile.budgets.runtimeCacheTargetBytes, null)
                    } : null,
                    lastDiagnosticScan: cacheDiagnostic,
                    cacheStorageEnumeratedForReport: false
                },
                iframes: collectIframes(),
                mainThread: collectMainThread(),
                media: collectMedia()
            };
        });
    }

    function reportFileName() {
        return 'vellumos-pi-diagnostics-' + isoTime(Date.now())
            .replace(/[-:]/g, '')
            .replace(/\.\d{3}Z$/, 'Z') + '.json';
    }

    function exportReport(options) {
        var opts = options || {};
        return buildReport().then(function (report) {
            var json = JSON.stringify(report, null, 2);
            var fileName = cleanText(opts.fileName, 180) || reportFileName();
            if (opts.download === false) {
                return { report: report, fileName: fileName, bytes: json.length * 2, downloaded: false };
            }
            if (typeof root.Blob !== 'function' || !root.URL || typeof root.URL.createObjectURL !== 'function') {
                throw new Error('This browser cannot create the diagnostic download.');
            }
            var blob = new root.Blob([json], { type: 'application/json;charset=utf-8' });
            var objectUrl = root.URL.createObjectURL(blob);
            var anchor = root.document.createElement('a');
            anchor.href = objectUrl;
            anchor.download = fileName;
            anchor.style.display = 'none';
            root.document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            root.setTimeout(function () { root.URL.revokeObjectURL(objectUrl); }, 1000);
            return { report: report, fileName: fileName, bytes: blob.size, downloaded: true };
        });
    }

    var api = {
        version: VERSION,
        schema: SCHEMA,
        getSnapshot: function () {
            return {
                version: VERSION,
                startedAt: startedAt,
                mainThread: collectMainThread(),
                media: collectMedia(),
                iframes: collectIframes()
            };
        },
        buildReport: buildReport,
        exportReport: exportReport,
        _test: {
            recordLongTask: recordLongTask,
            recordMediaEvent: recordMediaEvent,
            mediaEventLimit: MEDIA_EVENT_LIMIT,
            longTaskLimit: LONG_TASK_LIMIT,
            safeUrl: safeUrl
        }
    };

    root.VellumPiDiagnostics = Object.freeze(api);
    startLongTaskObserver();
    startMediaObserver();
})(typeof window !== 'undefined' ? window : globalThis);
