// ===== SERVER FILE API WRAPPER =====
// Provides async functions for server-side file operations
// Uses kom=F* endpoints via terning.html and POST /api/fupload

(function () {
    'use strict';

    const HTTP_FALLBACK_MIN_GAP_MS = 50;
    const HTTP_FALLBACK_TIMEOUT_MS = 15000;
    const HTTP_UPLOAD_TIMEOUT_MS = 45000;
    const HTTP_FALLBACK_MAX_QUEUE = 50;
    const LIST_DIR_NEGATIVE_CACHE_TTL_MS = 3000;
    const LIST_DIR_NEGATIVE_CACHE_MAX = 200;
    const FILE_OPERATION_MAX_ACTIVE = 3;
    const FILE_OPERATION_MAX_TRANSFERS = 1;
    const FILE_OPERATION_MAX_FOREGROUND_TRANSFERS = 1;
    const FILE_OPERATION_MAX_QUEUE = 48;
    const FILE_OPERATION_MAX_BACKGROUND_QUEUE = 12;
    const FILE_OPERATION_RETRY_DELAYS_MS = [1000, 2000, 5000, 10000, 30000];
    const SERVER_FILES_TRACE_KEY = '__vellumos_server_files_trace__';
    const SERVER_FILES_TRACE_LIMIT = 260;
    let httpFallbackQueue = Promise.resolve();
    let httpFallbackLastAt = 0;
    let httpFallbackQueued = 0;
    let httpFallbackRejected = 0;
    let listDirDedupeHits = 0;
    let listDirNegativeCacheHits = 0;
    const listDirInFlight = new Map();
    const listDirNegativeCache = new Map();
    const fileOperationQueue = [];
    const fileOperationDedupe = new Map();
    const activeFileOperationTasks = new Set();
    const fileOperationByExternalId = new Map();
    const fileOperationMetrics = {
        submitted: 0,
        started: 0,
        completed: 0,
        failed: 0,
        rejected: 0,
        cancelled: 0,
        expired: 0,
        timedOut: 0,
        retried: 0,
        coalesced: 0,
        maxQueued: 0
    };
    let fileOperationSequence = 0;
    let fileOperationPriorityCursor = 0;
    let fileOperationActive = 0;
    let fileOperationActiveTransfers = 0;
    let fileOperationActiveForegroundTransfers = 0;
    let fileOperationDrainTimer = null;
    let fileOperationDrainAt = 0;
    let fileOperationPageSuspended = false;
    let serverFilePressure = {
        active: false,
        reason: '',
        retryAfterMs: 0,
        changedAt: 0
    };

    function readTrace() {
        try {
            const raw = window.localStorage ? window.localStorage.getItem(SERVER_FILES_TRACE_KEY) : '';
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    function writeTrace(entries) {
        try {
            if (!window.localStorage) return;
            window.localStorage.setItem(SERVER_FILES_TRACE_KEY, JSON.stringify((entries || []).slice(-SERVER_FILES_TRACE_LIMIT)));
        } catch (e) {
            // ignore
        }
    }

    function recordTrace(event, details) {
        try {
            const entry = {
                ts: Date.now(),
                iso: new Date().toISOString(),
                event: String(event || '').trim() || 'unknown'
            };
            if (details && typeof details === 'object') {
                Object.keys(details).forEach(function (key) {
                    entry[key] = details[key];
                });
            }
            const entries = readTrace();
            entries.push(entry);
            writeTrace(entries);
            return entry;
        } catch (e) {
            return null;
        }
    }

    window.vellumServerFilesDebug = window.vellumServerFilesDebug || {};
    window.vellumServerFilesDebug.getTrace = function () {
        return readTrace();
    };
    window.vellumServerFilesDebug.clearTrace = function () {
        writeTrace([]);
        return true;
    };
    window.vellumServerFilesDebug.getState = function () {
        return {
            httpFallbackQueued: httpFallbackQueued,
            httpFallbackMaxQueue: HTTP_FALLBACK_MAX_QUEUE,
            httpFallbackRejected: httpFallbackRejected,
            listDirInFlight: listDirInFlight.size,
            listDirNegativeCached: listDirNegativeCache.size,
            listDirDedupeHits: listDirDedupeHits,
            listDirNegativeCacheHits: listDirNegativeCacheHits,
            scheduler: {
                active: fileOperationActive,
                activeTransfers: fileOperationActiveTransfers,
                activeForegroundTransfers: fileOperationActiveForegroundTransfers,
                queued: fileOperationQueue.length,
                inFlightDedupe: fileOperationDedupe.size,
                maxActive: FILE_OPERATION_MAX_ACTIVE,
                maxTransfers: FILE_OPERATION_MAX_TRANSFERS,
                maxForegroundTransfers: FILE_OPERATION_MAX_FOREGROUND_TRANSFERS,
                maxQueue: FILE_OPERATION_MAX_QUEUE,
                pageSuspended: fileOperationPageSuspended,
                pressure: Object.assign({}, serverFilePressure),
                metrics: Object.assign({}, fileOperationMetrics)
            }
        };
    };

    function delay(ms) {
        return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
    }

    function createFileOperationError(code, retryAfterMs) {
        const error = new Error(String(code || 'FILE_OPERATION_ERROR'));
        error.code = String(code || 'FILE_OPERATION_ERROR');
        error.retryAfterMs = Math.max(0, Number(retryAfterMs) || 0);
        return error;
    }

    function reportFileOperationPhase(task, phase, details) {
        if (!task || typeof task.onPhase !== 'function') return;
        try {
            task.onPhase(String(phase || 'unknown'), Object.assign({
                operationId: task.externalOperationId,
                attempt: task.attempt,
                maxAttempts: task.maxRetries + 1,
                queued: fileOperationQueue.length,
                active: fileOperationActive,
                activeTransfers: fileOperationActiveTransfers,
                activeForegroundTransfers: fileOperationActiveForegroundTransfers
            }, details || {}));
        } catch (e) {}
    }

    function normalizeFilePriority(value, fallback) {
        const normalized = String(value || fallback || 'normal').toLowerCase();
        if (normalized === 'critical' || normalized === 'background') return normalized;
        return 'normal';
    }

    function normalizeFileOrigin(value, fallback) {
        return String(value || fallback || 'server-files')
            .replace(/[^a-zA-Z0-9:._/-]/g, '-')
            .slice(0, 80) || 'server-files';
    }

    function getFileOperationErrorCode(error) {
        return String((error && (error.code || error.message)) || error || '').trim().toUpperCase();
    }

    function isRetryableFilePressureError(error) {
        const code = getFileOperationErrorCode(error);
        return code.indexOf('SERVER_BUSY_FILE_') === 0 ||
            code === 'SERVER_FILE_PRESSURE' ||
            code === 'SERVER_FILE_QUEUE_EXPIRED' ||
            code === 'HTTP_FILE_QUEUE_FULL' ||
            code === 'STORAGE_LOW_SPACE' ||
            code === 'STORAGE_TEMPORARILY_UNAVAILABLE';
    }

    function isRetryableFileTransportError(task, error) {
        if (!task || (!task.transfer && task.kind !== 'copy')) return false;
        const code = getFileOperationErrorCode(error);
        return code === 'UPLOAD_FAILED_NETWORK' ||
            code === 'HTTP_FILE_NETWORK_ERROR' ||
            code === 'HTTP_FILE_REQUEST_TIMEOUT' ||
            code === 'HTTP_FILE_SERVICE_UNAVAILABLE' ||
            code === 'WS_FILE_TRANSPORT_UNAVAILABLE' ||
            code.indexOf('WEBSOCKET DISCONNECTED') !== -1 ||
            code.indexOf('WEBSOCKET NOT CONNECTED') !== -1;
    }

    function isRetryableFileOperationError(task, error) {
        return isRetryableFilePressureError(error) || isRetryableFileTransportError(task, error);
    }

    function getFileOperationRetryDelay(task, error) {
        const serverDelay = Math.max(0, Number(error && error.retryAfterMs) || 0);
        const base = Math.max(serverDelay, FILE_OPERATION_RETRY_DELAYS_MS[Math.min(task.attempt, FILE_OPERATION_RETRY_DELAYS_MS.length - 1)] || 30000);
        const jitter = Math.round(base * (Math.random() * 0.3 - 0.15));
        return Math.max(250, base + jitter);
    }

    function releaseFileOperationSlot(task) {
        fileOperationActive = Math.max(0, fileOperationActive - 1);
        activeFileOperationTasks.delete(task);
        if (task.foreground) {
            fileOperationActiveForegroundTransfers = Math.max(0, fileOperationActiveForegroundTransfers - 1);
        } else if (task.transfer) {
            fileOperationActiveTransfers = Math.max(0, fileOperationActiveTransfers - 1);
        }
    }

    function scheduleFileOperationDrain(delayMs) {
        const targetAt = Date.now() + Math.max(0, Number(delayMs) || 0);
        if (fileOperationDrainTimer && fileOperationDrainAt <= targetAt) return;
        if (fileOperationDrainTimer) clearTimeout(fileOperationDrainTimer);
        fileOperationDrainAt = targetAt;
        fileOperationDrainTimer = setTimeout(function () {
            fileOperationDrainTimer = null;
            fileOperationDrainAt = 0;
            drainFileOperationQueue();
        }, Math.max(0, targetAt - Date.now()));
    }

    function finishFileOperationTask(task, method, value) {
        if (task.settled) return;
        task.settled = true;
        if (method === 'resolve') task.resolve(value);
        else task.reject(value);
    }

    function runFileOperationTaskWithinDeadline(task) {
        const remainingMs = Math.max(0, task.deadlineAt - Date.now());
        if (!remainingMs) {
            fileOperationMetrics.timedOut += 1;
            return Promise.reject(createFileOperationError('CLIENT_FILE_OPERATION_TIMEOUT', 0));
        }
        return new Promise(function (resolve, reject) {
            let settled = false;
            const timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (task.abortController) {
                    try { task.abortController.abort(); } catch (e) {}
                }
                fileOperationMetrics.timedOut += 1;
                recordTrace('scheduler:timeout', {
                    id: task.id,
                    kind: task.kind,
                    priority: task.priority,
                    origin: task.origin,
                    attempt: task.attempt,
                    durationMs: Date.now() - task.lastQueuedAt
                });
                reject(createFileOperationError('CLIENT_FILE_OPERATION_TIMEOUT', 0));
            }, remainingMs);
            Promise.resolve().then(function () {
                return task.run(task.abortController ? task.abortController.signal : null);
            }).then(function (result) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(result);
            }, function (error) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(error);
            });
        });
    }

    function startFileOperationTask(task) {
        task.started = true;
        task.attempt += 1;
        fileOperationActive += 1;
        activeFileOperationTasks.add(task);
        if (task.foreground) fileOperationActiveForegroundTransfers += 1;
        else if (task.transfer) fileOperationActiveTransfers += 1;
        fileOperationMetrics.started += 1;
        reportFileOperationPhase(task, 'started');
        recordTrace('scheduler:start', {
            id: task.id,
            kind: task.kind,
            priority: task.priority,
            origin: task.origin,
            attempt: task.attempt,
            active: fileOperationActive,
            queued: fileOperationQueue.length
        });

        runFileOperationTaskWithinDeadline(task).then(function (result) {
            releaseFileOperationSlot(task);
            fileOperationMetrics.completed += 1;
            if (['mkdir', 'delete', 'move', 'rmdir', 'upload', 'chmod', 'chown', 'chgrp'].indexOf(task.kind) !== -1) {
                listDirNegativeCache.clear();
            }
            recordTrace('scheduler:done', {
                id: task.id,
                kind: task.kind,
                priority: task.priority,
                origin: task.origin,
                attempt: task.attempt,
                durationMs: Date.now() - task.lastQueuedAt,
                active: fileOperationActive,
                queued: fileOperationQueue.length
            });
            reportFileOperationPhase(task, 'completed');
            finishFileOperationTask(task, 'resolve', result);
            drainFileOperationQueue();
        }, function (error) {
            releaseFileOperationSlot(task);
            const now = Date.now();
            const canRetry = isRetryableFileOperationError(task, error) &&
                task.attempt <= task.maxRetries &&
                now < task.deadlineAt &&
                !fileOperationPageSuspended;
            if (canRetry) {
                const retryDelayMs = getFileOperationRetryDelay(task, error);
                if (typeof task.onRetry === 'function') {
                    try {
                        task.onRetry({
                            attempt: task.attempt,
                            retryAfterMs: retryDelayMs,
                            error: getFileOperationErrorCode(error)
                        });
                    } catch (e) {}
                }
                reportFileOperationPhase(task, 'retrying', {
                    retryAfterMs: retryDelayMs,
                    error: getFileOperationErrorCode(error)
                });
                task.started = false;
                task.notBefore = now + retryDelayMs;
                task.lastQueuedAt = now;
                fileOperationQueue.push(task);
                fileOperationMetrics.retried += 1;
                fileOperationMetrics.maxQueued = Math.max(fileOperationMetrics.maxQueued, fileOperationQueue.length);
                recordTrace('scheduler:retry', {
                    id: task.id,
                    kind: task.kind,
                    priority: task.priority,
                    origin: task.origin,
                    attempt: task.attempt,
                    retryAfterMs: retryDelayMs,
                    error: getFileOperationErrorCode(error),
                    queued: fileOperationQueue.length
                });
                scheduleFileOperationDrain(retryDelayMs);
                drainFileOperationQueue();
                return;
            }
            fileOperationMetrics.failed += 1;
            recordTrace('scheduler:error', {
                id: task.id,
                kind: task.kind,
                priority: task.priority,
                origin: task.origin,
                attempt: task.attempt,
                error: getFileOperationErrorCode(error),
                active: fileOperationActive,
                queued: fileOperationQueue.length
            });
            reportFileOperationPhase(task, getFileOperationErrorCode(error) === 'UPLOAD_ABORTED' ? 'cancelled' : 'failed', {
                error: getFileOperationErrorCode(error)
            });
            finishFileOperationTask(task, 'reject', error);
            drainFileOperationQueue();
        });
    }

    function selectNextFileOperationIndex(now) {
        const weighted = ['critical', 'normal', 'critical', 'background', 'normal'];
        for (let offset = 0; offset < weighted.length; offset += 1) {
            const priority = weighted[(fileOperationPriorityCursor + offset) % weighted.length];
            if (priority === 'background' && serverFilePressure.active) continue;
            const index = fileOperationQueue.findIndex(function (task) {
                return task.priority === priority &&
                    task.notBefore <= now &&
                    (task.foreground
                        ? fileOperationActiveForegroundTransfers < FILE_OPERATION_MAX_FOREGROUND_TRANSFERS
                        : fileOperationActive < FILE_OPERATION_MAX_ACTIVE &&
                            (!task.transfer || fileOperationActiveTransfers < FILE_OPERATION_MAX_TRANSFERS));
            });
            if (index >= 0) {
                fileOperationPriorityCursor = (fileOperationPriorityCursor + offset + 1) % weighted.length;
                return index;
            }
        }
        return -1;
    }

    function drainFileOperationQueue() {
        if (fileOperationPageSuspended) return;
        const now = Date.now();
        for (let index = fileOperationQueue.length - 1; index >= 0; index -= 1) {
            const task = fileOperationQueue[index];
            if (task.deadlineAt > now) continue;
            fileOperationQueue.splice(index, 1);
            fileOperationMetrics.expired += 1;
            finishFileOperationTask(task, 'reject', createFileOperationError('CLIENT_FILE_QUEUE_EXPIRED', 0));
        }
        while (fileOperationQueue.length) {
            const selectedIndex = selectNextFileOperationIndex(Date.now());
            if (selectedIndex < 0) break;
            const task = fileOperationQueue.splice(selectedIndex, 1)[0];
            startFileOperationTask(task);
        }
        if (!fileOperationQueue.length) return;
        const nextReadyAt = fileOperationQueue.reduce(function (earliest, task) {
            if (task.priority === 'background' && serverFilePressure.active) return Math.min(earliest, task.deadlineAt);
            return Math.min(earliest, task.notBefore, task.deadlineAt);
        }, Number.POSITIVE_INFINITY);
        if (isFinite(nextReadyAt)) scheduleFileOperationDrain(Math.max(100, nextReadyAt - Date.now()));
    }

    function scheduleFileOperation(config, run) {
        const opts = config || {};
        const priority = normalizeFilePriority(opts.priority, 'normal');
        const origin = normalizeFileOrigin(opts.origin, opts.kind || 'server-files');
        const dedupeKey = String(opts.dedupeKey || '');
        const existing = dedupeKey ? fileOperationDedupe.get(dedupeKey) : null;
        fileOperationMetrics.submitted += 1;
        if (existing) {
            fileOperationMetrics.coalesced += 1;
            recordTrace('scheduler:dedupe', { kind: opts.kind || 'file', priority: priority, origin: origin });
            return existing;
        }
        const backgroundQueued = fileOperationQueue.filter(function (task) { return task.priority === 'background'; }).length;
        if (fileOperationPageSuspended || fileOperationQueue.length >= FILE_OPERATION_MAX_QUEUE ||
            (priority === 'background' && backgroundQueued >= FILE_OPERATION_MAX_BACKGROUND_QUEUE)) {
            fileOperationMetrics.rejected += 1;
            const code = fileOperationPageSuspended ? 'CLIENT_PAGE_SUSPENDED' :
                (priority === 'background' ? 'CLIENT_BACKGROUND_FILE_QUEUE_FULL' : 'CLIENT_FILE_QUEUE_FULL');
            return Promise.reject(createFileOperationError(code, priority === 'background' ? 5000 : 1000));
        }

        const now = Date.now();
        const requestedDeadline = Number(opts.deadlineMs) || 0;
        const defaultDeadline = opts.transfer ? 10 * 60 * 1000 : (priority === 'background' ? 120000 : 60000);
        const deadlineMs = Math.max(5000, Math.min(10 * 60 * 1000, requestedDeadline || defaultDeadline));
        let task;
        const promise = new Promise(function (resolve, reject) {
            task = {
                id: ++fileOperationSequence,
                kind: String(opts.kind || 'file'),
                priority: priority,
                origin: origin,
                transfer: !!opts.transfer,
                foreground: !!opts.foreground,
                externalOperationId: String(opts.operationId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120),
                run: run,
                resolve: resolve,
                reject: reject,
                attempt: 0,
                maxRetries: Math.max(0, Math.min(5, Number(opts.maxRetries) >= 0 ? Number(opts.maxRetries) : (priority === 'critical' ? 2 : 5))),
                onRetry: typeof opts.onRetry === 'function' ? opts.onRetry : null,
                onPhase: typeof opts.onPhase === 'function' ? opts.onPhase : null,
                abortController: typeof AbortController !== 'undefined' ? new AbortController() : null,
                enqueuedAt: now,
                lastQueuedAt: now,
                notBefore: now,
                deadlineAt: now + deadlineMs,
                settled: false,
                started: false
            };
            fileOperationQueue.push(task);
            if (task.externalOperationId) fileOperationByExternalId.set(task.externalOperationId, task);
            fileOperationMetrics.maxQueued = Math.max(fileOperationMetrics.maxQueued, fileOperationQueue.length);
            recordTrace('scheduler:queued', {
                id: task.id,
                kind: task.kind,
                priority: task.priority,
                origin: task.origin,
                transfer: task.transfer,
                queued: fileOperationQueue.length
            });
            reportFileOperationPhase(task, 'queued');
            drainFileOperationQueue();
        });
        const cleanup = function () {
            if (task && task.externalOperationId && fileOperationByExternalId.get(task.externalOperationId) === task) {
                fileOperationByExternalId.delete(task.externalOperationId);
            }
        };
        if (!dedupeKey) return promise.finally(cleanup);
        let tracked;
        tracked = promise.finally(function () {
            cleanup();
            if (fileOperationDedupe.get(dedupeKey) === tracked) fileOperationDedupe.delete(dedupeKey);
        });
        fileOperationDedupe.set(dedupeKey, tracked);
        return tracked;
    }

    function cancelQueuedFileOperations(reason) {
        const queued = fileOperationQueue.splice(0);
        for (const task of queued) {
            fileOperationMetrics.cancelled += 1;
            finishFileOperationTask(task, 'reject', createFileOperationError(reason || 'CLIENT_PAGE_SUSPENDED', 0));
        }
        if (fileOperationDrainTimer) clearTimeout(fileOperationDrainTimer);
        fileOperationDrainTimer = null;
        fileOperationDrainAt = 0;
    }

    function cancelFileOperation(operationId) {
        const normalized = String(operationId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
        const task = normalized ? fileOperationByExternalId.get(normalized) : null;
        if (!task || task.settled) return false;
        const queuedIndex = fileOperationQueue.indexOf(task);
        if (queuedIndex >= 0) {
            fileOperationQueue.splice(queuedIndex, 1);
            fileOperationMetrics.cancelled += 1;
            reportFileOperationPhase(task, 'cancelled');
            finishFileOperationTask(task, 'reject', createFileOperationError('UPLOAD_ABORTED', 0));
            drainFileOperationQueue();
            return true;
        }
        if (task.abortController) {
            try { task.abortController.abort(); } catch (e) {}
            return true;
        }
        return false;
    }

    window.addEventListener('tsimFilePressure', function (event) {
        const detail = event && event.detail ? event.detail : {};
        serverFilePressure = {
            active: !!detail.active,
            reason: String(detail.reason || ''),
            retryAfterMs: Math.max(0, Number(detail.retryAfterMs) || 0),
            changedAt: Date.now()
        };
        recordTrace(serverFilePressure.active ? 'scheduler:pressure-on' : 'scheduler:pressure-off', serverFilePressure);
        if (!serverFilePressure.active) drainFileOperationQueue();
    });

    window.addEventListener('pagehide', function () {
        fileOperationPageSuspended = true;
        cancelQueuedFileOperations('CLIENT_PAGE_SUSPENDED');
        activeFileOperationTasks.forEach(function (task) {
            if (task.abortController) {
                try { task.abortController.abort(); } catch (e) {}
            }
        });
    });

    window.addEventListener('pageshow', function () {
        fileOperationPageSuspended = false;
        drainFileOperationQueue();
    });

    function queueHttpFallback(task) {
        if (httpFallbackQueued >= HTTP_FALLBACK_MAX_QUEUE) {
            httpFallbackRejected += 1;
            recordTrace('httpFallback:reject', {
                queued: httpFallbackQueued,
                maxQueued: HTTP_FALLBACK_MAX_QUEUE
            });
            return Promise.reject(new Error('HTTP_FILE_QUEUE_FULL'));
        }
        httpFallbackQueued += 1;
        const run = async () => {
            const now = Date.now();
            const waitMs = Math.max(0, HTTP_FALLBACK_MIN_GAP_MS - (now - httpFallbackLastAt));
            if (waitMs > 0) {
                await delay(waitMs);
            }
            recordTrace('httpFallback:start', {
                queued: httpFallbackQueued,
                maxQueued: HTTP_FALLBACK_MAX_QUEUE
            });
            try {
                return await task();
            } finally {
                httpFallbackLastAt = Date.now();
                httpFallbackQueued = Math.max(0, httpFallbackQueued - 1);
                recordTrace('httpFallback:done', {
                    queued: httpFallbackQueued,
                    maxQueued: HTTP_FALLBACK_MAX_QUEUE
                });
            }
        };
        const next = httpFallbackQueue.catch(() => {}).then(run);
        httpFallbackQueue = next.catch(() => {});
        return next;
    }

    function runHttpTransfer(task) {
        recordTrace('httpTransfer:start', { queuedMetadata: httpFallbackQueued });
        return Promise.resolve().then(task).finally(function () {
            httpFallbackLastAt = Date.now();
            recordTrace('httpTransfer:done', { queuedMetadata: httpFallbackQueued });
        });
    }

    async function fetchWithTimeout(url, options, timeoutMs) {
        const timeout = Math.max(1000, Number(timeoutMs) || HTTP_FALLBACK_TIMEOUT_MS);
        if (typeof AbortController === 'undefined') {
            return fetch(url, options);
        }
        const controller = new AbortController();
        const externalSignal = options && options.signal;
        let externallyAborted = !!(externalSignal && externalSignal.aborted);
        const abortFromExternal = function () {
            externallyAborted = true;
            try { controller.abort(); } catch (e) {}
        };
        if (externalSignal && typeof externalSignal.addEventListener === 'function') {
            externalSignal.addEventListener('abort', abortFromExternal, { once: true });
        }
        if (externallyAborted) abortFromExternal();
        const timer = setTimeout(function () {
            try { controller.abort(); } catch (e) {}
        }, timeout);
        try {
            const requestOptions = Object.assign({}, options || {}, { signal: controller.signal });
            return await fetch(url, requestOptions);
        } catch (error) {
            const message = String(error && error.message || error || '').trim();
            if (message === 'The user aborted a request.' || message === 'signal is aborted without reason' || (error && error.name === 'AbortError')) {
                throw createFileOperationError(externallyAborted ? 'UPLOAD_ABORTED' : 'HTTP_FILE_REQUEST_TIMEOUT', 0);
            }
            if ((error && error.name === 'TypeError') || /failed to fetch|networkerror|network request failed/i.test(message)) {
                throw createFileOperationError('HTTP_FILE_NETWORK_ERROR', 1000);
            }
            throw error;
        } finally {
            clearTimeout(timer);
            if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
                externalSignal.removeEventListener('abort', abortFromExternal);
            }
        }
    }

    function getServerBaseURL() {
        return '/terning.html';
    }

    function getBrowserOrigin() {
        try {
            if (window.location.origin) return String(window.location.origin);
        } catch (e) {}
        const protocol = window.location.protocol;
        const host = window.location.hostname;
        const port = window.location.port;
        return port ? `${protocol}//${host}:${port}` : `${protocol}//${host}`;
    }

    function classifyFileApiTarget(url) {
        try {
            const browserOrigin = getBrowserOrigin();
            const target = new URL(String(url || ''), window.location.href);
            if (target.origin === browserOrigin) return 'same-origin';
            if (/^18\d{3}$/.test(String(target.port || ''))) return 'internal-port';
            return 'cross-origin';
        } catch (e) {
            return 'invalid-origin';
        }
    }

    function assertSameOriginFileApiUrl(url) {
        if (classifyFileApiTarget(url) !== 'same-origin') {
            throw createFileOperationError('FILE_API_ORIGIN_MISMATCH', 0);
        }
    }

    function getStorageIdentityName() {
        if (window.loginManager && typeof window.loginManager.getUsername === 'function') {
            const loginUsername = String(window.loginManager.getUsername() || '').trim();
            if (loginUsername) return loginUsername;
        }
        const playerName = typeof window.getPlayerName === 'function' ? window.getPlayerName() : 'unknown';
        return String(playerName || 'unknown').trim() || 'unknown';
    }

    function getNavnParam() {
        return `&navn=${encodeURIComponent(getStorageIdentityName())}`;
    }

    function getUploadNavn() {
        return encodeURIComponent(getStorageIdentityName());
    }

    function normalizeBase64Content(input) {
        const raw = (input || '').toString().trim();
        if (!raw) return '';
        if (/^data:/i.test(raw)) {
            const comma = raw.indexOf(',');
            return comma >= 0 ? raw.substring(comma + 1).trim() : '';
        }
        return raw;
    }

    function base64ToUint8Array(base64Content) {
        const compact = normalizeBase64Content(base64Content).replace(/\s+/g, '');
        if (!compact) return new Uint8Array(0);
        const padLen = (4 - (compact.length % 4)) % 4;
        const padded = compact + '='.repeat(padLen);
        const binary = atob(padded);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }

    function normalizeUploadPayload(filename, content) {
        const uploadName = (filename || '').toString().trim() || 'upload.bin';
        const octet = 'application/octet-stream';

        if (typeof File !== 'undefined' && content instanceof File) {
            return { blob: content, filename: uploadName || content.name || 'upload.bin' };
        }
        if (typeof Blob !== 'undefined' && content instanceof Blob) {
            return { blob: content, filename: uploadName };
        }
        if (content instanceof Uint8Array) {
            return { blob: new Blob([content], { type: octet }), filename: uploadName };
        }
        if (content instanceof ArrayBuffer) {
            return { blob: new Blob([new Uint8Array(content)], { type: octet }), filename: uploadName };
        }
        if (typeof content === 'string') {
            const bytes = base64ToUint8Array(content);
            return { blob: new Blob([bytes], { type: octet }), filename: uploadName };
        }

        throw new Error('UNSUPPORTED_UPLOAD_CONTENT');
    }

    function shouldPreferHttpUpload(content, options) {
        const opts = options || {};
        if (opts.forceHttp === true) return true;
        return false;
    }

    function getWebSocketFileTransport() {
        return window.TSimWebSocket || null;
    }

    async function waitForFileTransport(options) {
        const opts = options || {};
        const startedAt = Date.now();
        recordTrace('transport:wait-start', {
            forceHttp: !!opts.forceHttp,
            allowHttpFallback: !!opts.allowHttpFallback,
            wsTimeoutMs: Number(opts.wsTimeoutMs) || 0
        });
        if (opts.forceHttp === true) {
            recordTrace('transport:wait-done', {
                transport: 'http',
                reason: 'forceHttp',
                durationMs: Date.now() - startedAt
            });
            return { transport: 'http' };
        }

        const ws = getWebSocketFileTransport();
        if (ws && typeof ws.waitForFullySubscribed === 'function') {
            try {
                await ws.waitForFullySubscribed(opts.wsTimeoutMs || 15000);
            } catch (error) {
                recordTrace('transport:wait-error', {
                    transport: 'ws',
                    durationMs: Date.now() - startedAt,
                    error: error && error.message ? error.message : String(error || 'unknown')
                });
                if (opts.allowHttpFallback) {
                    recordTrace('transport:wait-done', {
                        transport: 'http',
                        reason: 'ws-wait-fallback',
                        durationMs: Date.now() - startedAt
                    });
                    return { transport: 'http', waitError: error };
                }
                throw new Error('WS_FILE_TRANSPORT_UNAVAILABLE');
            }
        }

        if (ws && typeof ws.isConnected === 'function' && ws.isConnected()) {
            recordTrace('transport:wait-done', {
                transport: 'ws',
                durationMs: Date.now() - startedAt
            });
            return { transport: 'ws', ws: ws };
        }

        if (opts.allowHttpFallback) {
            recordTrace('transport:wait-done', {
                transport: 'http',
                reason: 'no-ws-fallback',
                durationMs: Date.now() - startedAt
            });
            return { transport: 'http' };
        }

        recordTrace('transport:wait-error', {
            transport: 'none',
            durationMs: Date.now() - startedAt,
            error: 'WS_FILE_TRANSPORT_UNAVAILABLE'
        });
        throw new Error('WS_FILE_TRANSPORT_UNAVAILABLE');
    }

    function shouldAllowHttpFallback(options) {
        const opts = options || {};
        return opts.allowHttpFallback !== false;
    }

    function isRetryableWebSocketUploadError(error) {
        const message = String((error && error.message) || '').trim().toLowerCase();
        const code = String((error && error.code) || '').trim().toLowerCase();
        if (!message) return false;
        return code === 'file_upload_deadline_exceeded' ||
            message.indexOf('file_upload_deadline_exceeded') !== -1 ||
            message.indexOf('websocket disconnected') !== -1 ||
            message.indexOf('websocket not connected') !== -1 ||
            message.indexOf('disconnected') !== -1 ||
            message.indexOf('request timed out: file_upload') !== -1 ||
            message.indexOf('request timed out: file_upload_start') !== -1 ||
            message.indexOf('request timed out: file_upload_chunk') !== -1 ||
            message.indexOf('request timed out: file_upload_finish') !== -1;
    }

    function isRetryableWebSocketFileError(error) {
        const message = String((error && error.message) || error || '').trim().toLowerCase();
        if (!message) return false;
        return message.indexOf('ws_file_transport_unavailable') !== -1 ||
            message.indexOf('websocket disconnected') !== -1 ||
            message.indexOf('websocket not connected') !== -1 ||
            message.indexOf('disconnected') !== -1 ||
            message.indexOf('request timed out: file_') !== -1 ||
            message.indexOf('request timed out: quota') !== -1;
    }

    function createUploadHttpError(status, raw, serverCode, retryAfterMs) {
        var normalizedServerCode = String(serverCode || '').trim().toUpperCase();
        if (normalizedServerCode) {
            return createFileOperationError(normalizedServerCode, Math.max(0, Number(retryAfterMs) || 0));
        }
        if (status === 401) return new Error('NOT_LOGGED_IN');
        if (status === 507) {
            if (/INSUFFICIENT_STORAGE|insufficient storage|not enough (?:disk|storage)/i.test(String(raw || ''))) {
                return createFileOperationError('INSUFFICIENT_STORAGE', 0);
            }
            return createFileOperationError('QUOTA_EXCEEDED', 0);
        }
        if (status === 413) return new Error('Upload too large for server limit.');
        if (status === 502 || status === 503 || status === 504) {
            return createFileOperationError('HTTP_FILE_SERVICE_UNAVAILABLE', 1000);
        }
        const compact = (raw || '')
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (/upload\s*too\s*large|payload\s*too\s*large|too\s*large/i.test(compact)) {
            return new Error('Upload too large for server limit.');
        }
        return new Error(compact || ('UPLOAD_FAILED_' + status));
    }

    function createCopyHttpError(status, raw, serverCode, retryAfterMs) {
        const normalizedServerCode = String(serverCode || '').trim().toUpperCase();
        if (normalizedServerCode) {
            return createFileOperationError(normalizedServerCode, Math.max(0, Number(retryAfterMs) || 0));
        }
        if (status === 401) return new Error('NOT_LOGGED_IN');
        if (status === 403) return new Error('PERMISSION_DENIED');
        if (status === 404) return new Error('FILE_NOT_FOUND');
        if (status === 409) return new Error('ALREADY_EXISTS');
        if (status === 502 || status === 503 || status === 504) {
            return createFileOperationError('HTTP_FILE_SERVICE_UNAVAILABLE', 1000);
        }
        const compact = String(raw || '')
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        const upper = compact.toUpperCase();
        if (status === 503 && upper.indexOf('SERVER_BUSY_FILE_') === 0) {
            return createFileOperationError(upper, Math.max(1000, Number(retryAfterMs) || 0));
        }
        if (upper === 'STORAGE_TEMPORARILY_UNAVAILABLE') {
            return createFileOperationError(upper, Math.max(1000, Number(retryAfterMs) || 0));
        }
        return new Error(compact || ('FILE_COPY_FAILED_' + status));
    }

    function createDownloadHttpError(status, raw) {
        if (status === 401) return new Error('NOT_LOGGED_IN');
        if (status === 404) return new Error('FILE_NOT_FOUND');
        const compact = (raw || '')
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        return new Error(compact || ('DOWNLOAD_FAILED_' + status));
    }

    function createListDirHttpError(status, raw) {
        if (status === 401) return new Error('NOT_LOGGED_IN');
        if (status === 400) return new Error('NOT_A_DIRECTORY');
        if (status === 403) return new Error('PERMISSION_DENIED');
        if (status === 404) return new Error('DIR_NOT_FOUND');
        if (status === 503) return new Error('SERVER_BUSY_FILE_QUEUE');
        if (status === 504) return new Error('FILE_LIST_TIMEOUT');
        const compact = String(raw || '')
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (/not_a_directory|not a directory|enotdir/i.test(compact)) return new Error('NOT_A_DIRECTORY');
        if (/dir_not_found|directory not found|enoent/i.test(compact)) return new Error('DIR_NOT_FOUND');
        return new Error(compact || ('FILE_LIST_FAILED_' + status));
    }

    function getListDirErrorCode(error) {
        const message = String((error && error.message) || error || '').trim();
        const upper = message.toUpperCase();
        if (upper.indexOf('NOT_A_DIRECTORY') !== -1 || upper.indexOf('ENOTDIR') !== -1) return 'NOT_A_DIRECTORY';
        if (upper.indexOf('DIR_NOT_FOUND') !== -1 || upper.indexOf('ENOENT') !== -1) return 'DIR_NOT_FOUND';
        if (upper.indexOf('FILE_LIST_TIMEOUT') !== -1 || upper.indexOf('REQUEST TIMED OUT: FILE_LIST') !== -1) return 'FILE_LIST_TIMEOUT';
        if (upper.indexOf('SERVER_BUSY_FILE_QUEUE') !== -1 || upper.indexOf('HTTP_FILE_QUEUE_FULL') !== -1) return 'SERVER_BUSY_FILE_QUEUE';
        if (upper.indexOf('PERMISSION_DENIED') !== -1) return 'PERMISSION_DENIED';
        return '';
    }

    function getListDirCacheKey(dirPath, showAll, options) {
        const opts = options || {};
        return [
            String(dirPath || '').replace(/\\/g, '/').replace(/\/+$/, ''),
            showAll ? '1' : '0',
            opts.forceHttp === true ? 'force-http' : 'auto',
            shouldAllowHttpFallback(opts) ? 'fallback' : 'no-fallback'
        ].join('|');
    }

    function getCachedListDirNegative(cacheKey) {
        const cached = listDirNegativeCache.get(cacheKey);
        if (!cached) return null;
        if (cached.expiresAt <= Date.now()) {
            listDirNegativeCache.delete(cacheKey);
            return null;
        }
        return cached.error || null;
    }

    function cacheListDirNegative(cacheKey, errorCode) {
        if (errorCode !== 'DIR_NOT_FOUND' && errorCode !== 'NOT_A_DIRECTORY') return;
        if (listDirNegativeCache.size >= LIST_DIR_NEGATIVE_CACHE_MAX) {
            const firstKey = listDirNegativeCache.keys().next().value;
            if (firstKey) listDirNegativeCache.delete(firstKey);
        }
        listDirNegativeCache.set(cacheKey, {
            error: errorCode,
            expiresAt: Date.now() + (/\.trash|manifest|backup|sheet-sync|\.config/i.test(cacheKey)
                ? 30000
                : LIST_DIR_NEGATIVE_CACHE_TTL_MS)
        });
    }

    function guessFilenameFromPath(filePath) {
        const normalized = String(filePath || '').replace(/\\/g, '/').replace(/\/+$/, '');
        if (!normalized) return '';
        const parts = normalized.split('/');
        return decodeURIComponent(parts[parts.length - 1] || '');
    }

    function extractDownloadFilename(response, filePath) {
        const explicit = response.headers.get('x-download-filename');
        if (explicit) {
            try {
                return decodeURIComponent(explicit);
            } catch (e) {
                return explicit;
            }
        }
        const disposition = response.headers.get('content-disposition') || '';
        const utf8Match = disposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
        if (utf8Match && utf8Match[1]) {
            try {
                return decodeURIComponent(utf8Match[1]);
            } catch (e) {
                return utf8Match[1];
            }
        }
        const plainMatch = disposition.match(/filename\s*=\s*"([^"]+)"/i) || disposition.match(/filename\s*=\s*([^;]+)/i);
        if (plainMatch && plainMatch[1]) {
            return plainMatch[1].trim();
        }
        return guessFilenameFromPath(filePath);
    }

    function extractXhrErrorText(xhr) {
        try {
            if (!xhr) return Promise.resolve('');
            if (xhr.responseType === 'blob') {
                if (xhr.response && typeof xhr.response.text === 'function') {
                    return xhr.response.text().catch(function () { return ''; });
                }
                return Promise.resolve('');
            }
            if (xhr.responseType === 'arraybuffer') {
                if (xhr.response instanceof ArrayBuffer) {
                    try {
                        return Promise.resolve(new TextDecoder('utf-8').decode(new Uint8Array(xhr.response)));
                    } catch (e) {
                        return Promise.resolve('');
                    }
                }
                return Promise.resolve('');
            }
            return Promise.resolve(xhr.responseText || '');
        } catch (e) {
            return Promise.resolve('');
        }
    }

    async function downloadFileRaw(filePath, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'download-raw',
                priority: options.filePriority || 'normal',
                origin: options.fileOrigin || 'server-files:download-raw',
                deadlineMs: options.fileDeadlineMs,
                transfer: true,
                dedupeKey: [
                    'download-raw',
                    String(filePath || ''),
                    String(options.responseType || 'blob'),
                    options.decompress ? '1' : '0',
                    String(Math.max(0, Math.floor(Number(options.maxBytes) || 0))),
                    options.forceHttp ? 'http' : 'auto'
                ].join('|')
            }, function () {
                return downloadFileRaw(filePath, scheduledOptions);
            });
        }
        const startedAt = Date.now();
        recordTrace('downloadRaw:start', {
            path: String(filePath || ''),
            responseType: String(options.responseType || ''),
            decompress: !!options.decompress
        });
        try {
            const wantsBlob = options.responseType === 'blob';
            const wantsArrayBuffer = options.responseType === 'arrayBuffer' || options.responseType === 'bytes';
            const transport = await waitForFileTransport({
                forceHttp: !!options.forceHttp,
                allowHttpFallback: shouldAllowHttpFallback(options),
                wsTimeoutMs: options.wsTimeoutMs || 30000
            });
            if (!options.decompress && transport.transport === 'ws' && transport.ws && typeof transport.ws.fileDownloadRaw === 'function') {
                try {
                    const result = await transport.ws.fileDownloadRaw(filePath, options);
                    recordTrace('downloadRaw:done', {
                        path: String(filePath || ''),
                        transport: 'ws',
                        durationMs: Date.now() - startedAt,
                        size: Number(result && result.size) || 0
                    });
                    return result;
                } catch (error) {
                    if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                        throw error;
                    }
                    recordTrace('downloadRaw:ws-fallback', {
                        path: String(filePath || ''),
                        durationMs: Date.now() - startedAt,
                        error: error && error.message ? error.message : String(error || 'unknown')
                    });
                }
            }
        const decompressParam = options.decompress ? '&decompress=1' : '';
        const maxBytes = Math.max(0, Math.floor(Number(options.maxBytes) || 0));
        const maxBytesParam = maxBytes > 0 ? `&maxBytes=${encodeURIComponent(String(maxBytes))}` : '';
        const url = `${getServerBaseURL()}?kom=FDOWNLOAD&raw=1&path=${encodeURIComponent(filePath)}${decompressParam}${maxBytesParam}${getNavnParam()}&tid=${Date.now()}`;
        const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
        if (onProgress && typeof XMLHttpRequest !== 'undefined') {
            return await runHttpTransfer(function () { return new Promise(function(resolve, reject) {
                const xhr = new XMLHttpRequest();
                xhr.open('GET', url, true);
                xhr.withCredentials = true;
                xhr.responseType = wantsArrayBuffer ? 'arraybuffer' : 'blob';

                xhr.onprogress = function(event) {
                    try {
                        onProgress({
                            loaded: Math.max(0, Number(event.loaded) || 0),
                            total: event.lengthComputable ? Math.max(0, Number(event.total) || 0) : 0,
                            filename: guessFilenameFromPath(filePath),
                            state: 'downloading'
                        });
                    } catch (e) {
                        // Ignore progress callback errors.
                    }
                };

                xhr.onerror = function() {
                    reject(new Error('DOWNLOAD_FAILED_NETWORK'));
                };

                xhr.onabort = function() {
                    reject(new Error('DOWNLOAD_ABORTED'));
                };

                xhr.onload = function() {
                    if (xhr.status < 200 || xhr.status >= 300) {
                        extractXhrErrorText(xhr).then(function(rawText) {
                            reject(createDownloadHttpError(xhr.status, rawText || ''));
                        }).catch(function() {
                            reject(createDownloadHttpError(xhr.status, ''));
                        });
                        return;
                    }
                    const filename = extractDownloadFilename({
                        headers: {
                            get: function(name) {
                                return xhr.getResponseHeader(name);
                            }
                        }
                    }, filePath);
                    try {
                        const sizeValue = wantsArrayBuffer
                            ? ((xhr.response && xhr.response.byteLength) || 0)
                            : ((xhr.response && xhr.response.size) || 0);
                        onProgress({
                            loaded: sizeValue,
                            total: sizeValue,
                            filename: filename,
                            state: 'done'
                        });
                    } catch (e) {
                        // Ignore progress callback errors.
                    }
                    if (wantsArrayBuffer) {
                        const payload = { filename: filename, data: xhr.response, size: (xhr.response && xhr.response.byteLength) || 0 };
                        recordTrace('downloadRaw:done', {
                            path: String(filePath || ''),
                            transport: 'http',
                            durationMs: Date.now() - startedAt,
                            size: Number(payload.size) || 0
                        });
                        resolve(payload);
                        return;
                    }
                    const payload = { filename: filename, blob: xhr.response, size: (xhr.response && xhr.response.size) || 0 };
                    recordTrace('downloadRaw:done', {
                        path: String(filePath || ''),
                        transport: 'http',
                        durationMs: Date.now() - startedAt,
                        size: Number(payload.size) || 0
                    });
                    resolve(payload);
                };

                xhr.send();
            }); });
        }
        const response = await queueHttpFallback(() => fetchWithTimeout(url, { method: 'GET', mode: 'cors', credentials: 'include' }));
        if (!response.ok) {
            throw createDownloadHttpError(response.status, await response.text());
        }
        const filename = extractDownloadFilename(response, filePath);
        if (wantsBlob) {
            const blob = await response.blob();
            const payload = { filename: filename, blob: blob, size: blob.size };
            recordTrace('downloadRaw:done', {
                path: String(filePath || ''),
                transport: 'http',
                durationMs: Date.now() - startedAt,
                size: Number(blob.size) || 0
            });
            return payload;
        }
        if (wantsArrayBuffer) {
            const data = await response.arrayBuffer();
            const payload = { filename: filename, data: data, size: data.byteLength };
            recordTrace('downloadRaw:done', {
                path: String(filePath || ''),
                transport: 'http',
                durationMs: Date.now() - startedAt,
                size: Number(data.byteLength) || 0
            });
            return payload;
        }
        const fallbackBlob = await response.blob();
        const payload = { filename: filename, blob: fallbackBlob, size: fallbackBlob.size };
        recordTrace('downloadRaw:done', {
            path: String(filePath || ''),
            transport: 'http',
            durationMs: Date.now() - startedAt,
            size: Number(fallbackBlob.size) || 0
        });
        return payload;
        } catch (error) {
            recordTrace('downloadRaw:error', {
                path: String(filePath || ''),
                durationMs: Date.now() - startedAt,
                error: error && error.message ? error.message : String(error || 'unknown')
            });
            throw error;
        }
    }

    function getDownloadUrl(filePath, options) {
        options = options || {};
        const raw = options.raw === true || options.responseType === 'blob' || options.responseType === 'arrayBuffer' || options.responseType === 'bytes';
        const decompressParam = options.decompress ? '&decompress=1' : '';
        const viewParam = options.view ? '&view=1' : '';
        const rawParam = raw ? '&raw=1' : '';
        const maxBytes = Math.max(0, Math.floor(Number(options.maxBytes) || 0));
        const maxBytesParam = maxBytes > 0 ? `&maxBytes=${encodeURIComponent(String(maxBytes))}` : '';
        return `${getServerBaseURL()}?kom=FDOWNLOAD${rawParam}${viewParam}&path=${encodeURIComponent(filePath)}${decompressParam}${maxBytesParam}${getNavnParam()}&tid=${Date.now()}`;
    }

    async function uploadFileHttp(filename, content, dirPath, options) {
        options = options || {};
        const payload = normalizeUploadPayload(filename, content);
        const formData = new FormData();
        formData.append('file', payload.blob, payload.filename);
        if ((dirPath || '').toString().trim()) {
            formData.append('path', (dirPath || '').toString().trim());
        }
        if (options.compressed === true || options.compressed === '1' || options.compressed === 'true') {
            formData.append('compressed', '1');
        }

        const uploadUrl = `/api/fupload?navn=${getUploadNavn()}`;
        assertSameOriginFileApiUrl(uploadUrl);
        const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
        const onPhase = typeof options.onOperationPhase === 'function' ? options.onOperationPhase : null;
        const operationId = String(options.operationId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
        const targetClass = classifyFileApiTarget(uploadUrl);

        if (onProgress && typeof XMLHttpRequest !== 'undefined') {
            return await runHttpTransfer(function () { return new Promise(function(resolve, reject) {
                const xhr = new XMLHttpRequest();
                const abortSignal = options.abortSignal;
                const abortXhr = function () {
                    try { xhr.abort(); } catch (e) {}
                };
                if (abortSignal && abortSignal.aborted) {
                    reject(createFileOperationError('UPLOAD_ABORTED', 0));
                    return;
                }
                xhr.open('POST', uploadUrl, true);
                xhr.setRequestHeader('X-TSim-Request', '1');
                if (onPhase) onPhase('request-opened', { targetClass: targetClass });
                xhr.withCredentials = true;
                xhr.timeout = Math.max(15000, Number(options.httpTimeoutMs) || HTTP_UPLOAD_TIMEOUT_MS);
                if (operationId && typeof xhr.setRequestHeader === 'function') {
                    xhr.setRequestHeader('X-TSim-Operation-Id', operationId);
                }
                if (abortSignal && typeof abortSignal.addEventListener === 'function') {
                    abortSignal.addEventListener('abort', abortXhr, { once: true });
                }
                const cleanupAbort = function () {
                    if (abortSignal && typeof abortSignal.removeEventListener === 'function') {
                        abortSignal.removeEventListener('abort', abortXhr);
                    }
                };

                xhr.upload.onprogress = function(event) {
                    try {
                        const total = event.lengthComputable ? event.total : (payload.blob && payload.blob.size) || 0;
                        onProgress({
                            loaded: Math.max(0, Number(event.loaded) || 0),
                            total: total,
                            filename: payload.filename,
                            state: 'uploading'
                        });
                    } catch (e) {
                        // Ignore progress callback errors.
                    }
                };

                xhr.onerror = function() {
                    cleanupAbort();
                    reject(createFileOperationError('UPLOAD_FAILED_NETWORK', 1000));
                };

                xhr.ontimeout = function() {
                    cleanupAbort();
                    reject(createFileOperationError('HTTP_FILE_REQUEST_TIMEOUT', 1000));
                };

                xhr.onabort = function() {
                    cleanupAbort();
                    reject(createFileOperationError('UPLOAD_ABORTED', 0));
                };

                xhr.onload = function() {
                    cleanupAbort();
                    if (onPhase) onPhase('response', { targetClass: targetClass, status: xhr.status });
                    if (xhr.status >= 200 && xhr.status < 300) {
                        try {
                            onProgress({
                                loaded: (payload.blob && payload.blob.size) || 0,
                                total: (payload.blob && payload.blob.size) || 0,
                                filename: payload.filename,
                                state: 'done'
                            });
                        } catch (e) {
                            // Ignore progress callback errors.
                        }
                        resolve(xhr.responseText || 'OK');
                        return;
                    }
                    reject(createUploadHttpError(
                        xhr.status,
                        xhr.responseText || '',
                        xhr.getResponseHeader('X-TSim-Error-Code') || '',
                        Math.max(0, Number(xhr.getResponseHeader('Retry-After') || 0) * 1000)
                    ));
                };

                xhr.send(formData);
                if (onPhase) onPhase('request-sent', { targetClass: targetClass });
            }); });
        }

        if (onPhase) onPhase('request-opened', { targetClass: targetClass });
        const requestHeaders = { 'X-TSim-Request': '1' };
        if (operationId) requestHeaders['X-TSim-Operation-Id'] = operationId;
        if (onPhase) onPhase('request-sent', { targetClass: targetClass });
        const response = await runHttpTransfer(() => fetchWithTimeout(uploadUrl, {
            method: 'POST',
            mode: 'cors',
            credentials: 'include',
            headers: requestHeaders,
            body: formData,
            signal: options.abortSignal
        }, options.httpTimeoutMs || HTTP_UPLOAD_TIMEOUT_MS));
        if (onPhase) onPhase('response', { targetClass: targetClass, status: response.status });
        if (!response.ok) {
            throw createUploadHttpError(
                response.status,
                await response.text(),
                response.headers.get('X-TSim-Error-Code') || '',
                Math.max(0, Number(response.headers.get('Retry-After') || 0) * 1000)
            );
        }
        return await response.text();
    }

    /**
     * List directory contents on server.
     * @param {string} dirPath - Relative path, e.g. "exports/general"
     * @param {boolean} showAll - Show hidden files (default false)
     * @returns {Promise<Array<{name: string, size: number, mtime: string}>>}
     */
    async function listDir(dirPath, showAll, options) {
        options = options || {};
        const cacheKey = getListDirCacheKey(dirPath, showAll, options);
        const cachedNegative = getCachedListDirNegative(cacheKey);
        if (cachedNegative) {
            listDirNegativeCacheHits += 1;
            recordTrace('listDir:negative-cache', {
                path: String(dirPath || ''),
                showAll: !!showAll,
                error: cachedNegative
            });
            throw new Error(cachedNegative);
        }

        const existing = listDirInFlight.get(cacheKey);
        if (existing) {
            listDirDedupeHits += 1;
            recordTrace('listDir:dedupe', {
                path: String(dirPath || ''),
                showAll: !!showAll
            });
            return existing;
        }

        const startedAt = Date.now();
        const run = scheduleFileOperation({
            kind: 'list',
            priority: options.filePriority || 'normal',
            origin: options.fileOrigin || 'server-files:list',
            deadlineMs: options.fileDeadlineMs,
            dedupeKey: 'list|' + cacheKey
        }, async function () {
            recordTrace('listDir:start', {
                path: String(dirPath || ''),
                showAll: !!showAll
            });
            try {
                const transport = await waitForFileTransport({
                    forceHttp: !!options.forceHttp,
                    allowHttpFallback: shouldAllowHttpFallback(options),
                    wsTimeoutMs: options.wsTimeoutMs || 3000
                });
                if (transport.transport === 'ws' && transport.ws && typeof transport.ws.fileList === 'function') {
                    try {
                        const result = await transport.ws.fileList(dirPath, showAll, options);
                        recordTrace('listDir:done', {
                            path: String(dirPath || ''),
                            transport: 'ws',
                            durationMs: Date.now() - startedAt,
                            count: Array.isArray(result) ? result.length : 0
                        });
                        return result;
                    } catch (error) {
                        if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                            throw error;
                        }
                        recordTrace('listDir:ws-fallback', {
                            path: String(dirPath || ''),
                            durationMs: Date.now() - startedAt,
                            error: error && error.message ? error.message : String(error || 'unknown')
                        });
                    }
                }
                const url = `${getServerBaseURL()}?kom=FLS&path=${encodeURIComponent(dirPath || '')}&showall=${showAll ? 1 : 0}${getNavnParam()}&tid=${Date.now()}`;
                const response = await queueHttpFallback(() => fetchWithTimeout(url, { method: 'GET', mode: 'cors', credentials: 'include' }));
                if (!response.ok) {
                    throw createListDirHttpError(response.status, await response.text());
                }
                const result = await response.json();
                recordTrace('listDir:done', {
                    path: String(dirPath || ''),
                    transport: 'http',
                    durationMs: Date.now() - startedAt,
                    count: Array.isArray(result) ? result.length : 0
                });
                return result;
            } catch (error) {
                const errorCode = getListDirErrorCode(error);
                cacheListDirNegative(cacheKey, errorCode);
                recordTrace('listDir:error', {
                    path: String(dirPath || ''),
                    durationMs: Date.now() - startedAt,
                    error: errorCode || (error && error.message ? error.message : String(error || 'unknown'))
                });
                throw error;
            }
        });

        listDirInFlight.set(cacheKey, run);
        run.then(
            function () { listDirInFlight.delete(cacheKey); },
            function () { listDirInFlight.delete(cacheKey); }
        );
        return run;
    }

    /**
     * Create a directory on the server.
     * @param {string} dirPath - Relative path to create
     * @returns {Promise<string>}
     */
    async function mkdir(dirPath, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'mkdir',
                priority: options.filePriority || 'critical',
                origin: options.fileOrigin || 'server-files:mkdir',
                deadlineMs: options.fileDeadlineMs,
                dedupeKey: 'mkdir|' + String(dirPath || '')
            }, function () {
                return mkdir(dirPath, scheduledOptions);
            });
        }
        const transport = await waitForFileTransport({
            forceHttp: !!options.forceHttp,
            allowHttpFallback: shouldAllowHttpFallback(options),
            wsTimeoutMs: options.wsTimeoutMs || 3000
        });
        if (transport.transport === 'ws' && transport.ws && typeof transport.ws.fileMkdir === 'function') {
            try {
                return await transport.ws.fileMkdir(dirPath, options);
            } catch (error) {
                if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                    throw error;
                }
            }
        }
        const url = `${getServerBaseURL()}?kom=FMKDIR&path=${encodeURIComponent(dirPath)}${getNavnParam()}&tid=${Date.now()}`;
        const response = await queueHttpFallback(() => fetchWithTimeout(url, { method: 'POST', headers: { 'X-TSim-Request': '1' }, mode: 'cors', credentials: 'include' }));
        if (response.status === 401) throw new Error('NOT_LOGGED_IN');
        if (response.status === 409) throw new Error('ALREADY_EXISTS');
        if (!response.ok) throw new Error(await response.text());
        return await response.text();
    }

    /**
     * Delete a file on the server.
     * @param {string} filePath - Relative path to delete
     * @returns {Promise<string>}
     */
    async function deleteFile(filePath, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'delete',
                priority: options.filePriority || 'critical',
                origin: options.fileOrigin || 'server-files:delete',
                deadlineMs: options.fileDeadlineMs
            }, function () {
                return deleteFile(filePath, scheduledOptions);
            });
        }
        const transport = await waitForFileTransport({
            forceHttp: !!options.forceHttp,
            allowHttpFallback: shouldAllowHttpFallback(options),
            wsTimeoutMs: options.wsTimeoutMs || 3000
        });
        if (transport.transport === 'ws' && transport.ws && typeof transport.ws.fileDelete === 'function') {
            try {
                return await transport.ws.fileDelete(filePath, options);
            } catch (error) {
                if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                    throw error;
                }
            }
        }
        const url = `${getServerBaseURL()}?kom=FRM&path=${encodeURIComponent(filePath)}${getNavnParam()}&tid=${Date.now()}`;
        const response = await queueHttpFallback(() => fetchWithTimeout(url, { method: 'POST', headers: { 'X-TSim-Request': '1' }, mode: 'cors', credentials: 'include' }));
        if (response.status === 401) throw new Error('NOT_LOGGED_IN');
        if (!response.ok) throw new Error(await response.text());
        return await response.text();
    }

    /**
     * Download file from server (returns base64 content).
     * @param {string} filePath - Relative path
     * @returns {Promise<{filename: string, content: string, size: number}>}
     */
    async function downloadFile(filePath, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'download',
                priority: options.filePriority || 'normal',
                origin: options.fileOrigin || 'server-files:download',
                deadlineMs: options.fileDeadlineMs,
                transfer: true,
                dedupeKey: [
                    'download',
                    String(filePath || ''),
                    String(options.responseType || 'base64'),
                    String(Math.max(0, Math.floor(Number(options.maxBytes) || 0))),
                    options.forceHttp ? 'http' : 'auto'
                ].join('|')
            }, function () {
                return downloadFile(filePath, scheduledOptions);
            });
        }
        const startedAt = Date.now();
        recordTrace('download:start', {
            path: String(filePath || ''),
            responseType: String(options.responseType || '')
        });
        try {
            if (options.responseType === 'blob' || options.responseType === 'arrayBuffer' || options.responseType === 'bytes') {
                const result = await downloadFileRaw(filePath, options);
                recordTrace('download:done', {
                    path: String(filePath || ''),
                    transport: 'delegated',
                    durationMs: Date.now() - startedAt,
                    size: Number(result && result.size) || 0
                });
                return result;
            }
            const transport = await waitForFileTransport({
                forceHttp: !!options.forceHttp,
                allowHttpFallback: shouldAllowHttpFallback(options),
                wsTimeoutMs: options.wsTimeoutMs || 15000
            });
            if (transport.transport === 'ws' && transport.ws && typeof transport.ws.fileDownload === 'function') {
                try {
                    const result = await transport.ws.fileDownload(filePath, options);
                    recordTrace('download:done', {
                        path: String(filePath || ''),
                        transport: 'ws',
                        durationMs: Date.now() - startedAt,
                        size: Number(result && result.size) || 0
                    });
                    return result;
                } catch (error) {
                    if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                        throw error;
                    }
                    recordTrace('download:ws-fallback', {
                        path: String(filePath || ''),
                        durationMs: Date.now() - startedAt,
                        error: error && error.message ? error.message : String(error || 'unknown')
                    });
                }
            }
        const url = getDownloadUrl(filePath, options);
        const response = await queueHttpFallback(() => fetchWithTimeout(url, { method: 'GET', mode: 'cors', credentials: 'include' }));
        if (!response.ok) throw createDownloadHttpError(response.status, await response.text());
        const result = await response.json();
        recordTrace('download:done', {
            path: String(filePath || ''),
            transport: 'http',
            durationMs: Date.now() - startedAt,
            size: Number(result && result.size) || 0
        });
        return result;
        } catch (error) {
            recordTrace('download:error', {
                path: String(filePath || ''),
                durationMs: Date.now() - startedAt,
                error: error && error.message ? error.message : String(error || 'unknown')
            });
            throw error;
        }
    }

    /**
     * Upload file to server.
     * Via WebSocket: resumable chunked upload.
     * Via HTTP fallback: POST /api/fupload with multipart form data.
     * @param {string} filename - Just the filename (no path)
     * @param {string|File|Blob|Uint8Array|ArrayBuffer} content - File payload
     * @param {string} dirPath - Target directory
     * @param {{compressed?: boolean|string}} options - Optional upload flags
     * @returns {Promise<string>}
     */
    async function uploadFile(filename, content, dirPath, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'upload',
                priority: options.filePriority || 'normal',
                origin: options.fileOrigin || 'server-files:upload',
                deadlineMs: options.fileDeadlineMs,
                transfer: true,
                foreground: !!options.foreground,
                operationId: options.operationId,
                maxRetries: Number(options.maxRetries) >= 0 ? Number(options.maxRetries) : (options.foreground ? 1 : 5),
                onPhase: options.onOperationPhase,
                onRetry: function (retry) {
                    if (typeof options.onProgress !== 'function') return;
                    const total = Math.max(0, Number(content && content.size) || Number(content && content.byteLength) || 0);
                    options.onProgress({
                        loaded: 0,
                        total: total,
                        filename: String(filename || ''),
                        state: 'retrying',
                        attempt: retry && retry.attempt,
                        maxAttempts: Math.max(1, (Number(options.maxRetries) >= 0 ? Number(options.maxRetries) : 1) + 1),
                        retryAfterMs: retry && retry.retryAfterMs,
                        error: retry && retry.error
                    });
                }
            }, function (abortSignal) {
                scheduledOptions.abortSignal = abortSignal;
                return uploadFile(filename, content, dirPath, scheduledOptions);
            });
        }
        const normalizedFilename = (filename || '').toString().trim().toLowerCase();
        const normalizedDirPath = (dirPath || '')
            .toString()
            .replace(/\\/g, '/')
            .replace(/^\/+|\/+$/g, '')
            .toLowerCase();
        const isSheetSyncDir = normalizedDirPath === 'public_html/coc/sheet-sync' ||
            normalizedDirPath.endsWith('/public_html/coc/sheet-sync');

        // Block legacy uncompressed sheet-sync backup writes.
        if (isSheetSyncDir && normalizedFilename === 'most-recent-sheet-sync.json') {
            return 'SKIPPED_LEGACY_SHEET_SYNC_JSON_UPLOAD';
        }

        const preferHttp = shouldPreferHttpUpload(content, options);

        const transport = await waitForFileTransport({
            forceHttp: preferHttp,
            allowHttpFallback: shouldAllowHttpFallback(options),
            wsTimeoutMs: options.wsTimeoutMs || 30000
        });

        if (!preferHttp && transport.transport === 'ws' && transport.ws && typeof transport.ws.fileUpload === 'function') {
            const isCompressed = options.compressed === true || options.compressed === '1' || options.compressed === 'true';
            const wsContent = (typeof content === 'string') ? base64ToUint8Array(content) : content;
            try {
                return await transport.ws.fileUpload(filename, wsContent, dirPath, {
                    compressed: isCompressed,
                    onProgress: typeof options.onProgress === 'function' ? options.onProgress : null,
                    filePriority: options.filePriority,
                    fileOrigin: options.fileOrigin,
                    fileDeadlineMs: options.wsUploadDeadlineMs || options.fileDeadlineMs
                });
            } catch (error) {
                if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketUploadError(error))) {
                    throw error;
                }
            }
        }

        return await uploadFileHttp(filename, content, dirPath, options);
    }

    /**
     * Copy a file entirely on the server without transferring its contents
     * through the browser.
     */
    async function copyFile(srcPath, dstPath, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'copy',
                priority: options.filePriority || 'critical',
                origin: options.fileOrigin || 'server-files:copy',
                deadlineMs: options.fileDeadlineMs || 120000,
                transfer: true,
                maxRetries: Number(options.maxRetries) >= 0 ? Number(options.maxRetries) : 4
            }, function () {
                return copyFile(srcPath, dstPath, scheduledOptions);
            });
        }
        const url = `${getServerBaseURL()}?kom=FCP&src=${encodeURIComponent(srcPath || '')}` +
            `&dst=${encodeURIComponent(dstPath || '')}&overwrite=${options.overwrite ? '1' : '0'}` +
            `${getNavnParam()}&tid=${Date.now()}`;
        const response = await runHttpTransfer(() => fetchWithTimeout(url, {
            method: 'POST',
            headers: { 'X-TSim-Request': '1' },
            mode: 'cors',
            credentials: 'include'
        }, options.httpTimeoutMs || options.fileDeadlineMs || 120000));
        if (!response.ok) {
            throw createCopyHttpError(
                response.status,
                await response.text(),
                response.headers.get('X-TSim-Error-Code') || '',
                Math.max(0, Number(response.headers.get('Retry-After') || 0) * 1000)
            );
        }
        return await response.text();
    }

    /**
     * Check user's disk quota.
     * @returns {Promise<{usage: number, quota: number, available: number}>}
     */
    async function checkQuota(options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'quota',
                priority: options.filePriority || 'critical',
                origin: options.fileOrigin || 'server-files:quota',
                deadlineMs: options.fileDeadlineMs,
                dedupeKey: 'quota'
            }, function () {
                return checkQuota(scheduledOptions);
            });
        }
        const transport = await waitForFileTransport({
            forceHttp: !!options.forceHttp,
            allowHttpFallback: shouldAllowHttpFallback(options)
        });
        if (transport.transport === 'ws' && transport.ws && typeof transport.ws.checkQuota === 'function') {
            try {
                return await transport.ws.checkQuota(options);
            } catch (error) {
                if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                    throw error;
                }
            }
        }
        const storageIdentity = getStorageIdentityName();
        const url = `${getServerBaseURL()}?kom=QUOTA&QUOTAkom=get&target=${encodeURIComponent(storageIdentity)}&navn=${encodeURIComponent(storageIdentity)}&tid=${Date.now()}`;
        const response = await queueHttpFallback(() => fetchWithTimeout(url, { method: 'GET', mode: 'cors', credentials: 'include' }));
        if (response.status === 401) throw new Error('NOT_LOGGED_IN');
        if (!response.ok) throw new Error(await response.text());
        const text = await response.text();
        const parts = text.split(',');
        return {
            usage: parseInt(parts[0]) || 0,
            quota: parseInt(parts[1]) || 0,
            available: parseInt(parts[2]) || 0
        };
    }

    /**
     * Move/rename a file on the server.
     * @param {string} srcPath - Source relative path
     * @param {string} dstPath - Destination relative path
     * @returns {Promise<string>}
     */
    async function moveFile(srcPath, dstPath, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'move',
                priority: options.filePriority || 'critical',
                origin: options.fileOrigin || 'server-files:move',
                deadlineMs: options.fileDeadlineMs
            }, function () {
                return moveFile(srcPath, dstPath, scheduledOptions);
            });
        }
        const transport = await waitForFileTransport({
            forceHttp: !!options.forceHttp,
            allowHttpFallback: shouldAllowHttpFallback(options)
        });
        if (transport.transport === 'ws' && transport.ws && typeof transport.ws.fileMove === 'function') {
            try {
                return await transport.ws.fileMove(srcPath, dstPath, options);
            } catch (error) {
                if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                    throw error;
                }
            }
        }
        const url = `${getServerBaseURL()}?kom=FMV&src=${encodeURIComponent(srcPath)}&dst=${encodeURIComponent(dstPath)}${getNavnParam()}&tid=${Date.now()}`;
        const response = await queueHttpFallback(() => fetchWithTimeout(url, { method: 'POST', headers: { 'X-TSim-Request': '1' }, mode: 'cors', credentials: 'include' }));
        if (response.status === 401) throw new Error('NOT_LOGGED_IN');
        if (response.status === 404) throw new Error('FILE_NOT_FOUND');
        if (response.status === 409) throw new Error('ALREADY_EXISTS');
        if (!response.ok) throw new Error(await response.text());
        return await response.text();
    }

    /**
     * Remove an empty directory on the server.
     * @param {string} dirPath - Relative path to remove
     * @returns {Promise<string>}
     */
    async function removeDir(dirPath, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'rmdir',
                priority: options.filePriority || 'critical',
                origin: options.fileOrigin || 'server-files:rmdir',
                deadlineMs: options.fileDeadlineMs
            }, function () {
                return removeDir(dirPath, scheduledOptions);
            });
        }
        const transport = await waitForFileTransport({
            forceHttp: !!options.forceHttp,
            allowHttpFallback: shouldAllowHttpFallback(options)
        });
        if (transport.transport === 'ws' && transport.ws && typeof transport.ws.fileDirDelete === 'function') {
            try {
                return await transport.ws.fileDirDelete(dirPath, options);
            } catch (error) {
                if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                    throw error;
                }
            }
        }
        const url = `${getServerBaseURL()}?kom=FRMDIR&path=${encodeURIComponent(dirPath)}${getNavnParam()}&tid=${Date.now()}`;
        const response = await queueHttpFallback(() => fetchWithTimeout(url, { method: 'POST', headers: { 'X-TSim-Request': '1' }, mode: 'cors', credentials: 'include' }));
        if (response.status === 401) throw new Error('NOT_LOGGED_IN');
        if (response.status === 404) throw new Error('DIR_NOT_FOUND');
        if (response.status === 409) throw new Error('DIR_NOT_EMPTY');
        if (!response.ok) throw new Error(await response.text());
        return await response.text();
    }

    /**
     * Change file/directory permissions (mode).
     * @param {string} filePath - Relative path
     * @param {string} mode - Octal (e.g. "755") or symbolic (e.g. "u+x,g-w")
     * @returns {Promise<string>}
     */
    async function chmod(filePath, mode, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'chmod',
                priority: options.filePriority || 'critical',
                origin: options.fileOrigin || 'server-files:chmod',
                deadlineMs: options.fileDeadlineMs
            }, function () {
                return chmod(filePath, mode, scheduledOptions);
            });
        }
        const transport = await waitForFileTransport({
            forceHttp: !!options.forceHttp,
            allowHttpFallback: shouldAllowHttpFallback(options)
        });
        if (transport.transport === 'ws' && transport.ws && typeof transport.ws.fileChmod === 'function') {
            try {
                return await transport.ws.fileChmod(filePath, mode, options);
            } catch (error) {
                if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                    throw error;
                }
            }
        }
        const url = `${getServerBaseURL()}?kom=FCHMOD&path=${encodeURIComponent(filePath)}&mode=${encodeURIComponent(mode)}${getNavnParam()}&tid=${Date.now()}`;
        const response = await queueHttpFallback(() => fetchWithTimeout(url, { method: 'POST', headers: { 'X-TSim-Request': '1' }, mode: 'cors', credentials: 'include' }));
        if (response.status === 401) throw new Error('NOT_LOGGED_IN');
        if (response.status === 403) throw new Error('PERMISSION_DENIED');
        if (!response.ok) throw new Error(await response.text());
        return await response.text();
    }

    /**
     * Change file/directory owner (and optionally group).
     * @param {string} filePath - Relative path
     * @param {string} ownerSpec - "username" or "username:groupname"
     * @returns {Promise<string>}
     */
    async function chown(filePath, ownerSpec, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'chown',
                priority: options.filePriority || 'critical',
                origin: options.fileOrigin || 'server-files:chown',
                deadlineMs: options.fileDeadlineMs
            }, function () {
                return chown(filePath, ownerSpec, scheduledOptions);
            });
        }
        const transport = await waitForFileTransport({
            forceHttp: !!options.forceHttp,
            allowHttpFallback: shouldAllowHttpFallback(options)
        });
        if (transport.transport === 'ws' && transport.ws && typeof transport.ws.fileChown === 'function') {
            try {
                return await transport.ws.fileChown(filePath, ownerSpec, options);
            } catch (error) {
                if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                    throw error;
                }
            }
        }
        const url = `${getServerBaseURL()}?kom=FCHOWN&path=${encodeURIComponent(filePath)}&owner=${encodeURIComponent(ownerSpec)}${getNavnParam()}&tid=${Date.now()}`;
        const response = await queueHttpFallback(() => fetchWithTimeout(url, { method: 'POST', headers: { 'X-TSim-Request': '1' }, mode: 'cors', credentials: 'include' }));
        if (response.status === 401) throw new Error('NOT_LOGGED_IN');
        if (response.status === 403) throw new Error('PERMISSION_DENIED');
        if (!response.ok) throw new Error(await response.text());
        return await response.text();
    }

    /**
     * Change file/directory group.
     * @param {string} filePath - Relative path
     * @param {string} group - Group name
     * @returns {Promise<string>}
     */
    async function chgrp(filePath, group, options) {
        options = options || {};
        if (!options.__fileSchedulerActive) {
            const scheduledOptions = Object.assign({}, options, { __fileSchedulerActive: true });
            return scheduleFileOperation({
                kind: 'chgrp',
                priority: options.filePriority || 'critical',
                origin: options.fileOrigin || 'server-files:chgrp',
                deadlineMs: options.fileDeadlineMs
            }, function () {
                return chgrp(filePath, group, scheduledOptions);
            });
        }
        const transport = await waitForFileTransport({
            forceHttp: !!options.forceHttp,
            allowHttpFallback: shouldAllowHttpFallback(options)
        });
        if (transport.transport === 'ws' && transport.ws && typeof transport.ws.fileChgrp === 'function') {
            try {
                return await transport.ws.fileChgrp(filePath, group, options);
            } catch (error) {
                if (!(shouldAllowHttpFallback(options) && isRetryableWebSocketFileError(error))) {
                    throw error;
                }
            }
        }
        const url = `${getServerBaseURL()}?kom=FCHGRP&path=${encodeURIComponent(filePath)}&group=${encodeURIComponent(group)}${getNavnParam()}&tid=${Date.now()}`;
        const response = await queueHttpFallback(() => fetch(url, { method: 'POST', headers: { 'X-TSim-Request': '1' }, mode: 'cors', credentials: 'include' }));
        if (response.status === 401) throw new Error('NOT_LOGGED_IN');
        if (response.status === 403) throw new Error('PERMISSION_DENIED');
        if (!response.ok) throw new Error(await response.text());
        return await response.text();
    }

    window.serverFiles = {
        listDir: listDir,
        mkdir: mkdir,
        deleteFile: deleteFile,
        downloadFile: downloadFile,
        getDownloadUrl: getDownloadUrl,
        uploadFile: uploadFile,
        copyFile: copyFile,
        checkQuota: checkQuota,
        moveFile: moveFile,
        removeDir: removeDir,
        chmod: chmod,
        chown: chown,
        chgrp: chgrp,
        cancelOperation: cancelFileOperation
    };
})();
