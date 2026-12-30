(function (root) {
    'use strict';

    if (!root || root.TSimOperations) return;

    var STORAGE_KEY = 'tsim.operations.v1';
    var STORAGE_VERSION = 1;
    var TERMINAL_RETENTION_MS = 24 * 60 * 60 * 1000;
    var ACTIVE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
    var LEASE_MS = 15000;
    var HEARTBEAT_MS = 5000;
    var MAX_OPERATIONS = 100;
    var ownerId = createId('owner');
    var handles = Object.create(null);
    var listeners = [];

    function now() {
        return Date.now();
    }

    function createId(prefix) {
        var random = '';
        try {
            if (root.crypto && typeof root.crypto.randomUUID === 'function') {
                random = root.crypto.randomUUID().replace(/-/g, '');
            }
        } catch (e) { }
        if (!random) {
            random = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
        }
        return String(prefix || 'operation').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()
            + '-' + now().toString(36) + '-' + random.slice(0, 20);
    }

    function clone(value) {
        if (value === undefined) return undefined;
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (e) {
            return null;
        }
    }

    function readStore() {
        var parsed = null;
        try {
            parsed = JSON.parse(root.localStorage.getItem(STORAGE_KEY) || 'null');
        } catch (e) { }
        if (!parsed || parsed.version !== STORAGE_VERSION || !Array.isArray(parsed.operations)) {
            return { version: STORAGE_VERSION, operations: [] };
        }
        return parsed;
    }

    function isTerminalStatus(status) {
        return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'timed-out';
    }

    function pruneOperations(operations) {
        var current = now();
        return (Array.isArray(operations) ? operations : []).filter(function (operation) {
            if (!operation || !operation.operationId) return false;
            var age = current - Math.max(0, Number(operation.updatedAt) || 0);
            return age <= (isTerminalStatus(operation.status) ? TERMINAL_RETENTION_MS : ACTIVE_RETENTION_MS);
        }).sort(function (left, right) {
            return (Number(right.updatedAt) || 0) - (Number(left.updatedAt) || 0);
        }).slice(0, MAX_OPERATIONS);
    }

    function writeStore(store) {
        var payload = {
            version: STORAGE_VERSION,
            operations: pruneOperations(store && store.operations)
        };
        try {
            root.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
        } catch (e) { }
    }

    function emit(operation) {
        var snapshot = clone(operation);
        listeners.slice().forEach(function (listener) {
            try { listener(snapshot); } catch (e) { }
        });
        try {
            if (typeof root.CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
                root.dispatchEvent(new root.CustomEvent('tsim-operation-changed', { detail: snapshot }));
            }
        } catch (e2) { }
    }

    function save(operation, shouldEmit) {
        var store = readStore();
        var found = false;
        store.operations = store.operations.map(function (existing) {
            if (existing.operationId !== operation.operationId) return existing;
            found = true;
            return clone(operation);
        });
        if (!found) store.operations.push(clone(operation));
        writeStore(store);
        if (shouldEmit !== false) emit(operation);
        return clone(operation);
    }

    function get(operationId) {
        var target = String(operationId || '').trim();
        if (!target) return null;
        var operations = readStore().operations;
        for (var index = 0; index < operations.length; index += 1) {
            if (operations[index].operationId === target) return clone(operations[index]);
        }
        return null;
    }

    function list(filter) {
        var query = filter || {};
        return pruneOperations(readStore().operations).filter(function (operation) {
            if (query.kind && operation.kind !== query.kind) return false;
            if (query.resumeKey && operation.resumeKey !== query.resumeKey) return false;
            if (query.status && operation.status !== query.status) return false;
            if (query.activeOnly && isTerminalStatus(operation.status)) return false;
            return true;
        }).map(clone);
    }

    function hasLiveForeignLease(operation) {
        return !!operation && operation.leaseOwner && operation.leaseOwner !== ownerId &&
            Number(operation.leaseUntil) > now() && !isTerminalStatus(operation.status);
    }

    function isResumable(operation) {
        if (!operation || !operation.operationId) return false;
        if (operation.status === 'completed' || operation.status === 'cancelled') return false;
        return !hasLiveForeignLease(operation);
    }

    function findByResumeKey(resumeKey, options) {
        var target = String(resumeKey || '').trim();
        if (!target) return null;
        var opts = options || {};
        var matches = list({ resumeKey: target }).filter(function (operation) {
            if (operation.status === 'completed') return false;
            if (operation.status === 'cancelled' && !opts.includeCancelled) return false;
            if (opts.resumableOnly && !isResumable(operation)) return false;
            return true;
        });
        return matches.length ? matches[0] : null;
    }

    function normalizeProgress(value) {
        var numeric = Number(value);
        if (!Number.isFinite(numeric)) return 0;
        return Math.max(0, Math.min(100, Math.round(numeric * 10) / 10));
    }

    function makeError(code, message) {
        var error = new Error(String(message || code || 'Operation failed'));
        error.code = String(code || 'OPERATION_FAILED');
        return error;
    }

    function errorInfo(error, fallbackCode) {
        return {
            code: String(error && error.code || fallbackCode || 'OPERATION_FAILED'),
            message: String(error && error.message || error || 'Operation failed')
        };
    }

    function createOperation(options) {
        var opts = options || {};
        var timestamp = now();
        return {
            schemaVersion: STORAGE_VERSION,
            operationId: String(opts.operationId || createId(opts.kind || 'operation')),
            kind: String(opts.kind || 'operation').trim() || 'operation',
            resumeKey: String(opts.resumeKey || '').trim(),
            label: String(opts.label || '').trim(),
            status: 'pending',
            phase: String(opts.phase || 'pending').trim() || 'pending',
            progress: normalizeProgress(opts.progress),
            attempt: 0,
            maxAttempts: Math.max(1, Math.round(Number(opts.maxAttempts) || 1)),
            timeoutMs: Math.max(250, Math.round(Number(opts.timeoutMs) || 30000)),
            deadlineAt: 0,
            retryAt: 0,
            createdAt: timestamp,
            startedAt: 0,
            updatedAt: timestamp,
            finishedAt: 0,
            leaseOwner: '',
            leaseUntil: 0,
            canCancel: true,
            canRetry: false,
            canResume: true,
            metadata: clone(opts.metadata || {}) || {},
            checkpoint: clone(opts.checkpoint || null),
            result: null,
            error: null
        };
    }

    function prepareOperation(options) {
        var opts = options || {};
        var operation = opts.operationId ? get(opts.operationId) : null;
        if (!operation && opts.resumeKey) {
            operation = findByResumeKey(opts.resumeKey, { resumableOnly: false });
        }
        if (!operation || operation.status === 'completed' || operation.status === 'cancelled') {
            operation = createOperation(opts);
        } else {
            if (hasLiveForeignLease(operation)) return operation;
            var previousStatus = operation.status;
            if (operation.status === 'failed' || operation.status === 'timed-out') {
                operation.attempt = 0;
                operation.phase = 'resuming';
            } else if (previousStatus === 'running' || previousStatus === 'retry-wait') {
                operation.attempt = Math.max(0, Number(operation.attempt) - 1);
                operation.phase = 'resuming';
            }
            operation.status = 'pending';
            operation.error = null;
            operation.finishedAt = 0;
            operation.retryAt = 0;
            operation.canCancel = true;
            operation.canRetry = false;
            operation.canResume = true;
            if (opts.maxAttempts !== undefined) {
                operation.maxAttempts = Math.max(1, Math.round(Number(opts.maxAttempts) || 1));
            }
            if (opts.timeoutMs !== undefined) {
                operation.timeoutMs = Math.max(250, Math.round(Number(opts.timeoutMs) || 30000));
            }
            if (opts.metadata) operation.metadata = clone(opts.metadata) || {};
        }
        operation.updatedAt = now();
        return save(operation);
    }

    function update(operationId, patch) {
        var operation = get(operationId);
        if (!operation) return null;
        var changes = patch || {};
        if (changes.phase !== undefined) operation.phase = String(changes.phase || '').trim();
        if (changes.progress !== undefined) operation.progress = normalizeProgress(changes.progress);
        if (changes.checkpoint !== undefined) operation.checkpoint = clone(changes.checkpoint);
        if (changes.metadata !== undefined) operation.metadata = clone(changes.metadata) || {};
        if (changes.message !== undefined) operation.message = String(changes.message || '').trim();
        operation.updatedAt = now();
        return save(operation);
    }

    function finish(operationId, status, details) {
        var operation = get(operationId);
        if (!operation) return null;
        var info = details || {};
        operation.status = status;
        operation.phase = String(info.phase || status).trim();
        operation.progress = status === 'completed' ? 100 : normalizeProgress(
            info.progress === undefined ? operation.progress : info.progress
        );
        operation.updatedAt = now();
        operation.finishedAt = operation.updatedAt;
        operation.deadlineAt = 0;
        operation.retryAt = 0;
        operation.leaseOwner = '';
        operation.leaseUntil = 0;
        operation.canCancel = false;
        operation.canRetry = status === 'failed' || status === 'timed-out' || status === 'cancelled';
        operation.canResume = operation.canRetry;
        operation.error = info.error ? clone(info.error) : null;
        if (info.result !== undefined) {
            var result = clone(info.result);
            try {
                operation.result = JSON.stringify(result).length <= 8192 ? result : null;
            } catch (e) {
                operation.result = null;
            }
        }
        return save(operation);
    }

    function complete(operationId, result) {
        return finish(operationId, 'completed', { phase: 'completed', result: result });
    }

    function fail(operationId, error) {
        return finish(operationId, 'failed', { phase: 'failed', error: errorInfo(error) });
    }

    function cancellableDelay(delayMs, signal) {
        return new Promise(function (resolve, reject) {
            var timer = root.setTimeout(done, Math.max(0, Number(delayMs) || 0));
            function done() {
                cleanup();
                resolve();
            }
            function abort() {
                cleanup();
                reject(makeError('OPERATION_CANCELLED', 'Operation cancelled'));
            }
            function cleanup() {
                root.clearTimeout(timer);
                if (signal && typeof signal.removeEventListener === 'function') {
                    signal.removeEventListener('abort', abort);
                }
            }
            if (signal && signal.aborted) return abort();
            if (signal && typeof signal.addEventListener === 'function') {
                signal.addEventListener('abort', abort, { once: true });
            }
        });
    }

    function shouldRetryOperation(options, error, operation) {
        if (error && error.code === 'OPERATION_CANCELLED') return false;
        if (error && error.code === 'OPERATION_DEADLINE' && !options.retryOnTimeout) return false;
        if (typeof options.shouldRetry === 'function') {
            try { return !!options.shouldRetry(error, clone(operation)); } catch (e) { return false; }
        }
        return true;
    }

    function retryDelay(options, attempt) {
        if (typeof options.retryDelayMs === 'function') {
            return Math.max(0, Number(options.retryDelayMs(attempt)) || 0);
        }
        var base = Math.max(0, Number(options.retryDelayMs) || 500);
        return Math.min(10000, base * Math.pow(2, Math.max(0, attempt - 1)));
    }

    function execute(operation, options, executor) {
        var operationId = operation.operationId;
        var handleState = {
            controller: null,
            heartbeat: 0,
            promise: null
        };
        handles[operationId] = handleState;

        handleState.promise = (async function () {
            var latest = operation;
            while (latest.attempt < latest.maxAttempts) {
                latest = get(operationId) || latest;
                if (latest.status === 'cancelled') {
                    throw makeError('OPERATION_CANCELLED', 'Operation cancelled');
                }
                latest.attempt += 1;
                latest.status = 'running';
                latest.phase = latest.phase === 'retry-wait' ? 'retrying' : (latest.phase || 'running');
                latest.startedAt = latest.startedAt || now();
                latest.updatedAt = now();
                latest.deadlineAt = latest.updatedAt + latest.timeoutMs;
                latest.retryAt = 0;
                latest.leaseOwner = ownerId;
                latest.leaseUntil = latest.updatedAt + LEASE_MS;
                latest.canCancel = true;
                latest.canRetry = false;
                latest.error = null;
                save(latest);

                var controller = typeof root.AbortController === 'function' ? new root.AbortController() : null;
                handleState.controller = controller;
                var signal = controller ? controller.signal : null;
                var deadlineTimer = root.setTimeout(function () {
                    var current = get(operationId);
                    if (current && current.status === 'running') {
                        current.status = 'timed-out';
                        current.phase = 'deadline exceeded';
                        current.error = errorInfo(makeError('OPERATION_DEADLINE', 'Operation deadline exceeded'));
                        current.updatedAt = now();
                        save(current);
                    }
                    if (controller) controller.abort();
                }, latest.timeoutMs);
                handleState.heartbeat = root.setInterval(function () {
                    var current = get(operationId);
                    if (!current || current.status === 'cancelled') {
                        if (controller) controller.abort();
                        return;
                    }
                    if (current.leaseOwner !== ownerId || isTerminalStatus(current.status)) return;
                    current.leaseUntil = now() + LEASE_MS;
                    current.updatedAt = now();
                    save(current, false);
                }, HEARTBEAT_MS);

                var context = {
                    operationId: operationId,
                    kind: latest.kind,
                    attempt: latest.attempt,
                    maxAttempts: latest.maxAttempts,
                    deadlineAt: latest.deadlineAt,
                    signal: signal,
                    setPhase: function (phase, progress, message) {
                        var current = get(operationId);
                        if (!current || current.status === 'cancelled' || (signal && signal.aborted)) {
                            throw makeError('OPERATION_CANCELLED', 'Operation cancelled');
                        }
                        current.phase = String(phase || '').trim() || current.phase;
                        if (progress !== undefined) current.progress = normalizeProgress(progress);
                        if (message !== undefined) current.message = String(message || '').trim();
                        current.updatedAt = now();
                        current.leaseOwner = ownerId;
                        current.leaseUntil = current.updatedAt + LEASE_MS;
                        save(current);
                        return clone(current);
                    },
                    setProgress: function (progress, message) {
                        return this.setPhase((get(operationId) || {}).phase, progress, message);
                    },
                    checkpoint: function (value) {
                        return update(operationId, { checkpoint: value });
                    },
                    getOperation: function () {
                        return get(operationId);
                    },
                    throwIfCancelled: function () {
                        var current = get(operationId);
                        if (!current || current.status === 'cancelled' || (signal && signal.aborted)) {
                            var code = current && current.status === 'timed-out'
                                ? 'OPERATION_DEADLINE'
                                : 'OPERATION_CANCELLED';
                            throw makeError(code, code === 'OPERATION_DEADLINE'
                                ? 'Operation deadline exceeded'
                                : 'Operation cancelled');
                        }
                    }
                };

                var abortPromise = signal ? new Promise(function (_resolve, reject) {
                    function onAbort() {
                        var current = get(operationId);
                        var deadlineExceeded = current && current.status === 'timed-out';
                        reject(makeError(
                            deadlineExceeded ? 'OPERATION_DEADLINE' : 'OPERATION_CANCELLED',
                            deadlineExceeded ? 'Operation deadline exceeded' : 'Operation cancelled'
                        ));
                    }
                    if (signal.aborted) onAbort();
                    else signal.addEventListener('abort', onAbort, { once: true });
                }) : null;

                try {
                    var task = Promise.resolve().then(function () { return executor(context); });
                    var result = await (abortPromise ? Promise.race([task, abortPromise]) : task);
                    root.clearTimeout(deadlineTimer);
                    root.clearInterval(handleState.heartbeat);
                    var beforeComplete = get(operationId);
                    if (beforeComplete && beforeComplete.status === 'cancelled') {
                        throw makeError('OPERATION_CANCELLED', 'Operation cancelled');
                    }
                    if (beforeComplete && beforeComplete.status === 'timed-out') {
                        throw makeError('OPERATION_DEADLINE', 'Operation deadline exceeded');
                    }
                    complete(operationId, result);
                    return result;
                } catch (error) {
                    root.clearTimeout(deadlineTimer);
                    root.clearInterval(handleState.heartbeat);
                    var current = get(operationId) || latest;
                    var cancelled = current.status === 'cancelled' || (error && error.code === 'OPERATION_CANCELLED');
                    var timedOut = current.status === 'timed-out' || (error && error.code === 'OPERATION_DEADLINE');
                    if (cancelled) {
                        finish(operationId, 'cancelled', {
                            phase: 'cancelled',
                            error: errorInfo(error, 'OPERATION_CANCELLED')
                        });
                        throw makeError('OPERATION_CANCELLED', 'Operation cancelled');
                    }
                    if (current.attempt < current.maxAttempts && shouldRetryOperation(options, error, current)) {
                        var delayMs = retryDelay(options, current.attempt);
                        current.status = 'retry-wait';
                        current.phase = 'retrying';
                        current.retryAt = now() + delayMs;
                        current.deadlineAt = 0;
                        current.error = errorInfo(error, timedOut ? 'OPERATION_DEADLINE' : 'OPERATION_FAILED');
                        current.updatedAt = now();
                        current.leaseOwner = ownerId;
                        current.leaseUntil = current.retryAt + LEASE_MS;
                        save(current);
                        await cancellableDelay(delayMs, signal);
                        latest = get(operationId) || current;
                        continue;
                    }
                    finish(operationId, timedOut ? 'timed-out' : 'failed', {
                        phase: timedOut ? 'deadline exceeded' : 'failed',
                        error: errorInfo(error, timedOut ? 'OPERATION_DEADLINE' : 'OPERATION_FAILED')
                    });
                    throw error;
                }
            }
            var exhausted = makeError('OPERATION_RETRIES_EXHAUSTED', 'Operation retries exhausted');
            fail(operationId, exhausted);
            throw exhausted;
        })().finally(function () {
            root.clearInterval(handleState.heartbeat);
            delete handles[operationId];
        });

        return handleState.promise;
    }

    function waitForForeignOperation(operation, options, executor) {
        return new Promise(function (resolve, reject) {
            var timer = root.setInterval(function () {
                var current = get(operation.operationId);
                if (!current) {
                    root.clearInterval(timer);
                    reject(makeError('OPERATION_MISSING', 'Operation state is missing'));
                    return;
                }
                if (!isTerminalStatus(current.status) && hasLiveForeignLease(current)) return;
                root.clearInterval(timer);
                if (!isTerminalStatus(current.status)) {
                    var resumed = prepareOperation(Object.assign({}, options || {}, {
                        operationId: current.operationId,
                        kind: current.kind,
                        resumeKey: current.resumeKey
                    }));
                    execute(resumed, options || {}, executor).then(resolve, reject);
                    return;
                }
                if (current.status === 'completed') {
                    resolve(current.result === null ? true : clone(current.result));
                    return;
                }
                reject(makeError(
                    current.error && current.error.code || 'OPERATION_FAILED',
                    current.error && current.error.message || 'Operation failed'
                ));
            }, 250);
        });
    }

    function buildHandle(operationId, promise) {
        return {
            operationId: operationId,
            promise: promise,
            cancel: function (reason) { return cancel(operationId, reason); },
            getOperation: function () { return get(operationId); }
        };
    }

    function run(options, executor) {
        if (typeof executor !== 'function') throw new Error('Operation executor is required.');
        var opts = options || {};
        var operation = prepareOperation(opts);
        if (handles[operation.operationId]) {
            return buildHandle(operation.operationId, handles[operation.operationId].promise);
        }
        if (hasLiveForeignLease(operation)) {
            return buildHandle(operation.operationId, waitForForeignOperation(operation, opts, executor));
        }
        return buildHandle(operation.operationId, execute(operation, opts, executor));
    }

    function cancel(operationId, reason) {
        var operation = get(operationId);
        if (!operation || isTerminalStatus(operation.status)) return false;
        operation.status = 'cancelled';
        operation.phase = 'cancelled';
        operation.error = errorInfo(makeError('OPERATION_CANCELLED', reason || 'Operation cancelled'));
        operation.updatedAt = now();
        operation.finishedAt = operation.updatedAt;
        operation.deadlineAt = 0;
        operation.retryAt = 0;
        operation.leaseOwner = '';
        operation.leaseUntil = 0;
        operation.canCancel = false;
        operation.canRetry = true;
        operation.canResume = true;
        save(operation);
        if (handles[operationId] && handles[operationId].controller) {
            handles[operationId].controller.abort();
        }
        return true;
    }

    function retry(operationId, executor, options) {
        var operation = get(operationId);
        if (!operation) throw new Error('Operation not found: ' + operationId);
        var opts = Object.assign({}, options || {}, {
            operationId: operationId,
            kind: operation.kind,
            resumeKey: operation.resumeKey,
            metadata: operation.metadata,
            timeoutMs: (options && options.timeoutMs) || operation.timeoutMs,
            maxAttempts: (options && options.maxAttempts) || operation.maxAttempts
        });
        return run(opts, executor);
    }

    function resume(resumeKey, executor, options) {
        var operation = findByResumeKey(resumeKey, { resumableOnly: true });
        var opts = Object.assign({}, options || {}, {
            operationId: operation && operation.operationId,
            resumeKey: resumeKey,
            kind: (options && options.kind) || (operation && operation.kind) || 'operation'
        });
        return run(opts, executor);
    }

    function subscribe(listener, options) {
        if (typeof listener !== 'function') return function () { };
        listeners.push(listener);
        if (options && options.immediate) {
            list(options.filter || {}).forEach(function (operation) {
                try { listener(operation); } catch (e) { }
            });
        }
        return function () {
            listeners = listeners.filter(function (candidate) { return candidate !== listener; });
        };
    }

    function acknowledgeLaunchFromLocation() {
        var location = root.location;
        if (!location || !location.href) return;
        var target;
        try { target = new URL(location.href); } catch (e) { return; }
        var operationId = String(target.searchParams.get('_tsimOperationId') || '').trim();
        var acknowledgement = String(target.searchParams.get('_tsimOperationAck') || '').trim();
        if (!operationId || acknowledgement !== 'load') return;
        var acknowledge = function () {
            if (get(operationId)) complete(operationId, { acknowledgedAt: now(), url: location.pathname || '' });
            try {
                target.searchParams.delete('_tsimOperationId');
                target.searchParams.delete('_tsimOperationAck');
                if (root.history && typeof root.history.replaceState === 'function') {
                    root.history.replaceState(root.history.state, '', target.pathname + target.search + target.hash);
                }
            } catch (e2) { }
        };
        if (root.document && root.document.readyState === 'complete') {
            root.setTimeout(acknowledge, 0);
        } else if (typeof root.addEventListener === 'function') {
            root.addEventListener('load', acknowledge, { once: true });
        }
    }

    if (typeof root.addEventListener === 'function') {
        root.addEventListener('storage', function (event) {
            if (!event || event.key !== STORAGE_KEY) return;
            list().forEach(function (operation) {
                if (handles[operation.operationId] && operation.status === 'cancelled') {
                    var controller = handles[operation.operationId].controller;
                    if (controller) controller.abort();
                }
                emit(operation);
            });
        });
    }

    root.TSimOperations = Object.freeze({
        version: STORAGE_VERSION,
        storageKey: STORAGE_KEY,
        run: run,
        retry: retry,
        resume: resume,
        cancel: cancel,
        complete: complete,
        fail: fail,
        update: update,
        get: get,
        list: list,
        findByResumeKey: findByResumeKey,
        isTerminal: function (operation) { return isTerminalStatus(operation && operation.status); },
        isResumable: isResumable,
        subscribe: subscribe
    });

    acknowledgeLaunchFromLocation();
})(typeof window !== 'undefined' ? window : globalThis);
