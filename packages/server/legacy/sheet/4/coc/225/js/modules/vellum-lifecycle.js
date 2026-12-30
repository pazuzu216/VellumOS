(function (root) {
    'use strict';

    if (!root || (root.VellumLifecycle && root.VellumLifecycle.version)) return;

    var VERSION = '1.1.0';
    var VALID_STATES = {
        active: true,
        suspended: true,
        background: true,
        detached: true,
        disposed: true
    };
    var VALID_POLICIES = {
        pause: true,
        throttle: true,
        keep: true,
        'close-only': true
    };
    var scopes = new Map();
    var subscribers = [];

    function now() {
        try {
            if (root.performance && typeof root.performance.now === 'function') return root.performance.now();
        } catch (_) { }
        return Date.now();
    }

    function normalizeState(value, fallback) {
        value = String(value || '').toLowerCase();
        return VALID_STATES[value] ? value : (fallback || 'active');
    }

    function normalizePolicy(value, fallback) {
        value = String(value || '').toLowerCase();
        return VALID_POLICIES[value] ? value : (fallback || 'pause');
    }

    function positiveNumber(value, fallback) {
        value = Number(value);
        return isFinite(value) && value >= 0 ? value : fallback;
    }

    function callSafely(callback, context, args) {
        try {
            return callback.apply(context || null, args || []);
        } catch (error) {
            root.setTimeout(function () { throw error; }, 0);
            return undefined;
        }
    }

    function emitChange(scope, reason) {
        scope.updatedAt = Date.now();
        var event = {
            scopeId: scope.id,
            state: scope.state,
            reason: String(reason || ''),
            snapshot: scope.snapshot(false)
        };
        subscribers.slice().forEach(function (subscriber) {
            callSafely(subscriber, null, [event]);
        });
        try {
            if (typeof root.CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
                root.dispatchEvent(new root.CustomEvent('vellum-lifecycle-change', { detail: event }));
            }
        } catch (_) { }
    }

    function resourceShouldRun(resource, state) {
        if (!resource || resource.disposed || state === 'disposed') return false;
        if (resource.ownerDomain && root.VellumInstanceCoordinator &&
            typeof root.VellumInstanceCoordinator.owns === 'function' &&
            !root.VellumInstanceCoordinator.owns(resource.ownerDomain, resource.ownerSurfaceId || '')) {
            return false;
        }
        if (resource.policy === 'keep' || resource.policy === 'close-only') return true;
        if (resource.policy === 'throttle') return true;
        return state === 'active' || state === 'detached';
    }

    function intervalForState(resource, state) {
        var baseMs = resource.baseIntervalMs;
        if (resource.policy !== 'throttle') return baseMs;
        if (state === 'suspended') {
            return positiveNumber(resource.suspendedIntervalMs, Math.max(1000, baseMs * 4));
        }
        if (state === 'background') {
            return positiveNumber(resource.backgroundIntervalMs, positiveNumber(resource.suspendedIntervalMs, Math.max(1000, baseMs * 4)));
        }
        return baseMs;
    }

    function makeHandle(scope, resource) {
        return {
            id: resource.id,
            kind: resource.kind,
            get active() { return !!resource.active; },
            get disposed() { return !!resource.disposed; },
            dispose: function (reason) {
                scope._disposeResource(resource, reason || 'handle-dispose');
            }
        };
    }

    function LifecycleScope(id, options) {
        options = options || {};
        this.id = String(id || '').trim();
        this.type = String(options.type || 'task');
        this.label = String(options.label || this.id);
        this.state = normalizeState(options.initialState, 'active');
        this.defaultPolicy = normalizePolicy(options.defaultPolicy, this.state === 'background' ? 'keep' : 'pause');
        this.createdAt = Date.now();
        this.updatedAt = this.createdAt;
        this.reason = String(options.reason || 'created');
        this._nextResourceId = 0;
        this._resources = new Map();
        this._externalSnapshot = null;
    }

    LifecycleScope.prototype._addResource = function (kind, options, controller) {
        options = options || {};
        var resource = {
            id: this.id + ':resource:' + (++this._nextResourceId),
            kind: String(kind || 'custom'),
            label: String(options.label || kind || 'resource'),
            policy: normalizePolicy(options.policy, this.defaultPolicy),
            ownerDomain: String(options.ownerDomain || options.owner || '').trim().toLowerCase(),
            ownerSurfaceId: String(options.ownerSurfaceId || '').trim(),
            createdAt: Date.now(),
            active: false,
            disposed: false,
            controller: controller || {}
        };
        this._resources.set(resource.id, resource);
        this._reconcileResource(resource, 'register');
        emitChange(this, 'resource-added');
        return makeHandle(this, resource);
    };

    LifecycleScope.prototype._reconcileResource = function (resource, reason) {
        if (!resource || resource.disposed) return;
        var shouldRun = resourceShouldRun(resource, this.state);
        var desiredCadence = resource.kind === 'interval' ? intervalForState(resource, this.state) : null;
        var cadenceChanged = resource.active && resource.kind === 'interval' && resource.currentIntervalMs !== desiredCadence;

        if ((!shouldRun || cadenceChanged) && resource.active) {
            if (typeof resource.controller.stop === 'function') {
                resource.controller.stop(reason || 'state-change');
            }
            resource.active = false;
        }
        if (shouldRun && !resource.active) {
            if (typeof resource.controller.start === 'function') {
                resource.controller.start(this.state, desiredCadence);
            }
            resource.active = true;
            if (resource.kind === 'interval') resource.currentIntervalMs = desiredCadence;
        }
    };

    LifecycleScope.prototype._disposeResource = function (resource, reason) {
        if (!resource || resource.disposed) return;
        if (resource.active && typeof resource.controller.stop === 'function') {
            resource.controller.stop(reason || 'dispose');
        }
        resource.active = false;
        resource.disposed = true;
        if (typeof resource.controller.dispose === 'function') {
            resource.controller.dispose(reason || 'dispose');
        }
        this._resources.delete(resource.id);
        emitChange(this, reason || 'resource-disposed');
    };

    LifecycleScope.prototype.setState = function (state, reason) {
        state = normalizeState(state, this.state);
        if (this.state === 'disposed') return false;
        if (state === 'disposed') {
            this.dispose(reason || 'state-disposed');
            return true;
        }
        var changed = this.state !== state;
        this.state = state;
        this.reason = String(reason || 'state-change');
        this._resources.forEach(function (resource) {
            this._reconcileResource(resource, this.reason);
        }, this);
        if (changed) emitChange(this, this.reason);
        return changed;
    };

    LifecycleScope.prototype.interval = function (callback, intervalMs, options) {
        if (typeof callback !== 'function') throw new TypeError('interval callback must be a function');
        options = options || {};
        var scope = this;
        var timerId = null;
        var args = Array.isArray(options.args) ? options.args.slice() : [];
        var resourceRef = null;
        var controller = {
            start: function (_state, cadenceMs) {
                var delay = Math.max(1, positiveNumber(cadenceMs, positiveNumber(intervalMs, 0)));
                timerId = root.setInterval(function () {
                    callSafely(callback, options.context || root, args);
                }, delay);
                if (resourceRef) resourceRef.nativeId = timerId;
            },
            stop: function () {
                if (timerId !== null) root.clearInterval(timerId);
                timerId = null;
            }
        };
        var handle = this._addResource('interval', options, controller);
        resourceRef = this._resources.get(handle.id);
        if (resourceRef) {
            resourceRef.baseIntervalMs = Math.max(1, positiveNumber(intervalMs, 0));
            resourceRef.suspendedIntervalMs = options.suspendedIntervalMs;
            resourceRef.backgroundIntervalMs = options.backgroundIntervalMs;
            if (resourceRef.active && timerId === null) this._reconcileResource(resourceRef, 'interval-configured');
        }
        return handle;
    };

    LifecycleScope.prototype.timeout = function (callback, delayMs, options) {
        if (typeof callback !== 'function') throw new TypeError('timeout callback must be a function');
        options = options || {};
        var scope = this;
        var timerId = null;
        var remainingMs = Math.max(0, positiveNumber(delayMs, 0));
        var dueAt = 0;
        var resourceRef = null;
        var args = Array.isArray(options.args) ? options.args.slice() : [];
        var controller = {
            start: function () {
                dueAt = now() + remainingMs;
                timerId = root.setTimeout(function () {
                    timerId = null;
                    if (!resourceRef || resourceRef.disposed) return;
                    resourceRef.active = false;
                    resourceRef.disposed = true;
                    scope._resources.delete(resourceRef.id);
                    emitChange(scope, 'timeout-fired');
                    callSafely(callback, options.context || root, args);
                }, remainingMs);
            },
            stop: function () {
                if (timerId !== null) {
                    root.clearTimeout(timerId);
                    remainingMs = Math.max(0, dueAt - now());
                }
                timerId = null;
            }
        };
        var handle = this._addResource('timeout', options, controller);
        resourceRef = this._resources.get(handle.id);
        return handle;
    };

    LifecycleScope.prototype.animationFrame = function (callback, options) {
        if (typeof callback !== 'function') throw new TypeError('animationFrame callback must be a function');
        options = options || {};
        var scope = this;
        var frameId = null;
        var resourceRef = null;
        var requestFrame = typeof root.requestAnimationFrame === 'function'
            ? function (fn) { return root.requestAnimationFrame(fn); }
            : function (fn) { return root.setTimeout(function () { fn(now()); }, 16); };
        var cancelFrame = typeof root.cancelAnimationFrame === 'function'
            ? function (id) { root.cancelAnimationFrame(id); }
            : function (id) { root.clearTimeout(id); };
        var controller = {
            start: function () {
                frameId = requestFrame(function (timestamp) {
                    frameId = null;
                    if (!resourceRef || resourceRef.disposed) return;
                    resourceRef.active = false;
                    resourceRef.disposed = true;
                    scope._resources.delete(resourceRef.id);
                    emitChange(scope, 'animation-frame-fired');
                    callSafely(callback, options.context || root, [timestamp]);
                });
            },
            stop: function () {
                if (frameId !== null) cancelFrame(frameId);
                frameId = null;
            }
        };
        var handle = this._addResource('animationFrame', options, controller);
        resourceRef = this._resources.get(handle.id);
        return handle;
    };

    LifecycleScope.prototype.rafLoop = function (callback, options) {
        if (typeof callback !== 'function') throw new TypeError('rafLoop callback must be a function');
        options = options || {};
        var frameId = null;
        var running = false;
        var requestFrame = typeof root.requestAnimationFrame === 'function'
            ? function (fn) { return root.requestAnimationFrame(fn); }
            : function (fn) { return root.setTimeout(function () { fn(now()); }, 16); };
        var cancelFrame = typeof root.cancelAnimationFrame === 'function'
            ? function (id) { root.cancelAnimationFrame(id); }
            : function (id) { root.clearTimeout(id); };

        function tick(timestamp) {
            if (!running) return;
            callSafely(callback, options.context || root, [timestamp]);
            if (running) frameId = requestFrame(tick);
        }

        return this._addResource('rafLoop', options, {
            start: function () {
                if (running) return;
                running = true;
                frameId = requestFrame(tick);
            },
            stop: function () {
                running = false;
                if (frameId !== null) cancelFrame(frameId);
                frameId = null;
            }
        });
    };

    LifecycleScope.prototype.listen = function (target, type, listener, options) {
        if (!target || typeof target.addEventListener !== 'function' || typeof target.removeEventListener !== 'function') {
            throw new TypeError('listen target must support addEventListener/removeEventListener');
        }
        if (typeof listener !== 'function') throw new TypeError('listen callback must be a function');
        options = options || {};
        var listenerOptions = options.listenerOptions !== undefined ? options.listenerOptions : (options.capture || false);
        var attached = false;
        return this._addResource('listener', options, {
            start: function () {
                if (attached) return;
                target.addEventListener(type, listener, listenerOptions);
                attached = true;
            },
            stop: function () {
                if (!attached) return;
                target.removeEventListener(type, listener, listenerOptions);
                attached = false;
            }
        });
    };

    LifecycleScope.prototype.observe = function (observer, target, observeOptions, options) {
        if (!observer || typeof observer.observe !== 'function' || typeof observer.disconnect !== 'function') {
            throw new TypeError('observe requires an observer with observe/disconnect');
        }
        return this._addResource('observer', options || {}, {
            start: function () { observer.observe(target, observeOptions); },
            stop: function () { observer.disconnect(); },
            dispose: function () { observer.disconnect(); }
        });
    };

    LifecycleScope.prototype.closable = function (value, kind, options) {
        if (!value) throw new TypeError('closable value is required');
        options = options || {};
        if (!options.policy) options.policy = 'close-only';
        var method = String(options.closeMethod || 'close');
        return this._addResource(kind || 'custom', options, {
            start: function () { },
            stop: function () { },
            dispose: function () {
                if (typeof value[method] === 'function') value[method]();
            }
        });
    };

    LifecycleScope.prototype.cleanup = function (callback, options) {
        if (typeof callback !== 'function') throw new TypeError('cleanup callback must be a function');
        options = options || {};
        options.policy = 'close-only';
        return this._addResource('cleanup', options, {
            start: function () { },
            stop: function () { },
            dispose: function (reason) { callSafely(callback, null, [reason]); }
        });
    };

    LifecycleScope.prototype.custom = function (controller, options) {
        if (!controller || (typeof controller.start !== 'function' && typeof controller.stop !== 'function' && typeof controller.dispose !== 'function')) {
            throw new TypeError('custom resource requires start, stop, or dispose');
        }
        return this._addResource((options && options.kind) || 'custom', options || {}, controller);
    };

    LifecycleScope.prototype.setExternalSnapshot = function (snapshot) {
        this._externalSnapshot = snapshot && typeof snapshot === 'object' ? snapshot : null;
        emitChange(this, 'external-snapshot');
    };

    LifecycleScope.prototype.dispose = function (reason) {
        if (this.state === 'disposed') return;
        this.state = 'disposed';
        this.reason = String(reason || 'disposed');
        Array.from(this._resources.values()).forEach(function (resource) {
            this._disposeResource(resource, this.reason);
        }, this);
        this._resources.clear();
        emitChange(this, this.reason);
    };

    LifecycleScope.prototype.snapshot = function (includeResources) {
        var counts = {
            total: 0,
            active: 0,
            paused: 0,
            intervals: 0,
            timeouts: 0,
            animationFrames: 0,
            rafLoops: 0,
            listeners: 0,
            observers: 0,
            channels: 0,
            sockets: 0,
            cleanups: 0,
            custom: 0
        };
        var resources = [];
        this._resources.forEach(function (resource) {
            counts.total += 1;
            if (resource.active) counts.active += 1;
            else counts.paused += 1;
            if (resource.kind === 'interval') counts.intervals += 1;
            else if (resource.kind === 'timeout') counts.timeouts += 1;
            else if (resource.kind === 'animationFrame') counts.animationFrames += 1;
            else if (resource.kind === 'rafLoop') counts.rafLoops += 1;
            else if (resource.kind === 'listener') counts.listeners += 1;
            else if (resource.kind === 'observer') counts.observers += 1;
            else if (resource.kind === 'channel') counts.channels += 1;
            else if (resource.kind === 'socket') counts.sockets += 1;
            else if (resource.kind === 'cleanup') counts.cleanups += 1;
            else counts.custom += 1;
            if (includeResources) {
                resources.push({
                    id: resource.id,
                    kind: resource.kind,
                    label: resource.label,
                    policy: resource.policy,
                    ownerDomain: resource.ownerDomain || '',
                    ownerSurfaceId: resource.ownerSurfaceId || '',
                    active: !!resource.active,
                    createdAt: resource.createdAt
                });
            }
        });

        var external = this._externalSnapshot;
        if (external && external.counts) {
            Object.keys(counts).forEach(function (key) {
                var value = Number(external.counts[key]);
                if (isFinite(value) && value > 0) counts[key] += value;
            });
        }

        var result = {
            id: this.id,
            type: this.type,
            label: this.label,
            state: this.state,
            reason: this.reason,
            defaultPolicy: this.defaultPolicy,
            createdAt: this.createdAt,
            updatedAt: this.updatedAt,
            counts: counts,
            external: external || null
        };
        if (includeResources) result.resources = resources;
        return result;
    };

    function createScope(id, options) {
        id = String(id || '').trim();
        if (!id) throw new TypeError('scope id is required');
        var existing = scopes.get(id);
        if (existing && existing.state !== 'disposed') {
            options = options || {};
            if (options.label) existing.label = String(options.label);
            if (options.type) existing.type = String(options.type);
            return existing;
        }
        var scope = new LifecycleScope(id, options || {});
        scopes.set(id, scope);
        emitChange(scope, 'scope-created');
        return scope;
    }

    function getScope(id) {
        return scopes.get(String(id || '').trim()) || null;
    }

    function setState(id, state, reason) {
        var scope = getScope(id) || createScope(id, { initialState: state });
        return scope.setState(state, reason);
    }

    function disposeScope(id, reason) {
        id = String(id || '').trim();
        var scope = scopes.get(id);
        if (!scope) return false;
        scope.dispose(reason || 'scope-disposed');
        scopes.delete(id);
        return true;
    }

    function setExternalSnapshot(id, snapshot, options) {
        var scope = getScope(id) || createScope(id, options || {});
        scope.setExternalSnapshot(snapshot);
        return scope;
    }

    function getSnapshot(includeResources) {
        var list = [];
        var totals = {
            scopes: 0,
            activeScopes: 0,
            suspendedScopes: 0,
            backgroundScopes: 0,
            detachedScopes: 0,
            resources: 0,
            activeResources: 0,
            pausedResources: 0
        };
        scopes.forEach(function (scope) {
            if (scope.state === 'disposed') return;
            var snapshot = scope.snapshot(!!includeResources);
            list.push(snapshot);
            totals.scopes += 1;
            if (scope.state === 'active') totals.activeScopes += 1;
            else if (scope.state === 'suspended') totals.suspendedScopes += 1;
            else if (scope.state === 'background') totals.backgroundScopes += 1;
            else if (scope.state === 'detached') totals.detachedScopes += 1;
            totals.resources += snapshot.counts.total;
            totals.activeResources += snapshot.counts.active;
            totals.pausedResources += snapshot.counts.paused;
        });
        list.sort(function (a, b) { return a.id.localeCompare(b.id); });
        return {
            version: VERSION,
            capturedAt: Date.now(),
            totals: totals,
            scopes: list
        };
    }

    function subscribe(callback) {
        if (typeof callback !== 'function') throw new TypeError('subscriber must be a function');
        subscribers.push(callback);
        return function () {
            subscribers = subscribers.filter(function (item) { return item !== callback; });
        };
    }

    root.addEventListener('vellum-instance-ownership-change', function () {
        scopes.forEach(function (scope) {
            if (scope.state !== 'disposed') scope._resources.forEach(function (resource) {
                scope._reconcileResource(resource, 'instance-ownership-change');
            });
        });
    });

    root.VellumLifecycle = {
        version: VERSION,
        states: Object.keys(VALID_STATES),
        policies: Object.keys(VALID_POLICIES),
        createScope: createScope,
        getScope: getScope,
        setState: setState,
        disposeScope: disposeScope,
        setExternalSnapshot: setExternalSnapshot,
        getSnapshot: getSnapshot,
        subscribe: subscribe
    };
})(typeof window !== 'undefined' ? window : this);
