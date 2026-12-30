(function (root) {
    'use strict';

    if (!root || (root.VellumClientProfile && root.VellumClientProfile.version)) return;

    var VERSION = '1.6.0';
    var MB = 1024 * 1024;
    var GB = 1024 * MB;
    var OVERRIDE_KEY = 'vellumos_client_profile_override_v1';
    var VALID_MODES = { standard: true, balanced: true, constrained: true };
    var BUDGETS = {
        standard: {
            serviceWorkerInstallConcurrency: 6,
            runtimeCacheMaxEntries: 256,
            runtimeCacheTargetEntries: 192,
            runtimeCacheMaintenanceEvery: 16,
            runtimeCacheMaxResponseBytes: 8 * MB,
            runtimeCacheMaxBytes: 256 * MB,
            runtimeCacheTargetBytes: 192 * MB,
            inventoryMode: 'deferred',
            inventoryCacheMs: 5 * 60 * 1000,
            eventCheckDelayMs: 750,
            legacyMediaFallbackMaxBytes: 8 * MB,
            restoreAppWindowsAsShells: false,
            restoredForegroundAppLimit: 0,
            suspendHiddenHeavyApps: false,
            hibernateHiddenHeavyApps: false,
            hiddenHeavyAppHibernateDelayMs: 0,
            loadedHeavyAppLimit: 0,
            graphicsMaxDevicePixelRatio: 0,
            graphicsActiveTargetFps: 60,
            graphicsBackgroundTargetFps: 60,
            graphicsSuspendedTargetFps: 60,
            pauseHiddenCssAnimations: false
        },
        balanced: {
            serviceWorkerInstallConcurrency: 3,
            runtimeCacheMaxEntries: 160,
            runtimeCacheTargetEntries: 112,
            runtimeCacheMaintenanceEvery: 12,
            runtimeCacheMaxResponseBytes: 6 * MB,
            runtimeCacheMaxBytes: 128 * MB,
            runtimeCacheTargetBytes: 96 * MB,
            inventoryMode: 'deferred',
            inventoryCacheMs: 10 * 60 * 1000,
            eventCheckDelayMs: 1000,
            legacyMediaFallbackMaxBytes: 4 * MB,
            restoreAppWindowsAsShells: false,
            restoredForegroundAppLimit: 0,
            suspendHiddenHeavyApps: false,
            hibernateHiddenHeavyApps: false,
            hiddenHeavyAppHibernateDelayMs: 0,
            loadedHeavyAppLimit: 0,
            graphicsMaxDevicePixelRatio: 0,
            graphicsActiveTargetFps: 60,
            graphicsBackgroundTargetFps: 60,
            graphicsSuspendedTargetFps: 60,
            pauseHiddenCssAnimations: false
        },
        constrained: {
            serviceWorkerInstallConcurrency: 1,
            runtimeCacheMaxEntries: 64,
            runtimeCacheTargetEntries: 40,
            runtimeCacheMaintenanceEvery: 6,
            runtimeCacheMaxResponseBytes: 4 * MB,
            runtimeCacheMaxBytes: 32 * MB,
            runtimeCacheTargetBytes: 24 * MB,
            inventoryMode: 'manual',
            inventoryCacheMs: 15 * 60 * 1000,
            eventCheckDelayMs: 1500,
            legacyMediaFallbackMaxBytes: 0,
            restoreAppWindowsAsShells: true,
            restoredForegroundAppLimit: 1,
            suspendHiddenHeavyApps: true,
            hibernateHiddenHeavyApps: true,
            hiddenHeavyAppHibernateDelayMs: 3500,
            loadedHeavyAppLimit: 1,
            graphicsMaxDevicePixelRatio: 1,
            graphicsActiveTargetFps: 30,
            graphicsBackgroundTargetFps: 1,
            graphicsSuspendedTargetFps: 0,
            pauseHiddenCssAnimations: true
        }
    };

    var refreshPromise = null;
    var snapshot = null;
    var lastSignals = null;
    var reportedPressure = Object.create(null);
    var ASYNC_SIGNAL_TIMEOUT_MS = Math.max(50, Math.min(
        5000,
        Number(root.__vellumClientProfileAsyncSignalTimeoutMs) || 2000
    ));

    function clone(value) {
        try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
    }

    function finiteNumber(value, fallback) {
        value = Number(value);
        return isFinite(value) ? value : fallback;
    }

    function cleanText(value, maxLength) {
        return String(value == null ? '' : value).trim().substring(0, maxLength || 500);
    }

    function readOverride() {
        var value = '';
        try {
            if (root.location && typeof URLSearchParams === 'function') {
                value = new URLSearchParams(root.location.search || '').get('vellum_client_profile') || '';
            }
        } catch (_) {}
        if (!value) {
            try { value = root.localStorage && root.localStorage.getItem(OVERRIDE_KEY) || ''; } catch (_) {}
        }
        value = cleanText(value, 30).toLowerCase();
        return VALID_MODES[value] ? value : '';
    }

    function collectSyncSignals() {
        var navigatorValue = root.navigator || {};
        var userAgentData = navigatorValue.userAgentData || {};
        return {
            userAgent: cleanText(navigatorValue.userAgent, 1000),
            platform: cleanText(userAgentData.platform || navigatorValue.platform, 120),
            architecture: '',
            model: '',
            deviceMemoryGb: Math.max(0, finiteNumber(navigatorValue.deviceMemory, 0)),
            hardwareConcurrency: Math.max(0, Math.floor(finiteNumber(navigatorValue.hardwareConcurrency, 0))),
            quotaBytes: 0,
            usageBytes: 0,
            storageEstimateMs: 0,
            pressureKinds: Object.keys(reportedPressure),
            override: readOverride()
        };
    }

    function classify(signalsInput) {
        var signals = Object.assign(collectSyncSignals(), signalsInput || {});
        var identity = [signals.userAgent, signals.platform, signals.architecture, signals.model]
            .join(' ').toLowerCase();
        var explicitRaspberryPi = /raspberry|\brpi\b|bcm27/.test(identity);
        var linux = identity.indexOf('linux') !== -1;
        var android = identity.indexOf('android') !== -1;
        var arm = /aarch64|arm64|armv\d*|\barm\b/.test(identity);
        var linuxArm = linux && arm && !android;
        var reasons = [];
        var score = 0;
        var memory = Math.max(0, finiteNumber(signals.deviceMemoryGb, 0));
        var cores = Math.max(0, Math.floor(finiteNumber(signals.hardwareConcurrency, 0)));
        var quota = Math.max(0, finiteNumber(signals.quotaBytes, 0));
        var usage = Math.max(0, finiteNumber(signals.usageBytes, 0));
        var available = quota > 0 ? Math.max(0, quota - usage) : 0;
        var estimateMs = Math.max(0, finiteNumber(signals.storageEstimateMs, 0));
        var pressureKinds = Array.isArray(signals.pressureKinds)
            ? signals.pressureKinds.map(function (value) { return cleanText(value, 80).toLowerCase(); }).filter(Boolean)
            : [];

        if (explicitRaspberryPi) {
            score += 10;
            reasons.push('raspberry-pi');
        } else if (linuxArm) {
            score += 5;
            reasons.push('linux-arm');
        } else if (arm) {
            score += 1;
            reasons.push('arm');
        }
        if (memory > 0 && memory <= 2) {
            score += 3;
            reasons.push('memory-at-most-2gb');
        } else if (memory > 0 && memory <= 4) {
            score += 1;
            reasons.push('memory-at-most-4gb');
        }
        if (cores > 0 && cores <= 2) {
            score += 3;
            reasons.push('cpu-at-most-2-threads');
        } else if (cores > 0 && cores <= 4) {
            score += 1;
            reasons.push('cpu-at-most-4-threads');
        }
        if (quota > 0 && quota <= 256 * MB) {
            score += 3;
            reasons.push('quota-at-most-256mb');
        } else if (quota > 0 && quota <= 512 * MB) {
            score += 2;
            reasons.push('quota-at-most-512mb');
        } else if (quota > 0 && quota <= GB) {
            score += 1;
            reasons.push('quota-at-most-1gb');
        }
        if (quota > 0 && available <= 64 * MB) {
            score += 3;
            reasons.push('available-at-most-64mb');
        } else if (quota > 0 && available <= 128 * MB) {
            score += 2;
            reasons.push('available-at-most-128mb');
        } else if (quota > 0 && available <= 256 * MB) {
            score += 1;
            reasons.push('available-at-most-256mb');
        }
        if (estimateMs >= 750) {
            score += 2;
            reasons.push('slow-storage-estimate');
        }
        if (pressureKinds.indexOf('cache-operation-too-large') !== -1) {
            score += 5;
            reasons.push('cache-operation-too-large');
        }
        if (pressureKinds.indexOf('storage-quota-error') !== -1) {
            score += 5;
            reasons.push('storage-quota-error');
        }
        if (pressureKinds.indexOf('indexeddb-write-error') !== -1) {
            score += 3;
            reasons.push('indexeddb-write-error');
        }
        if (pressureKinds.indexOf('indexeddb-operation-error') !== -1) {
            score += 3;
            reasons.push('indexeddb-operation-error');
        }
        if (pressureKinds.indexOf('slow-storage-operation') !== -1) {
            score += 3;
            reasons.push('slow-storage-operation');
        }

        var mode = explicitRaspberryPi || linuxArm || score >= 5
            ? 'constrained'
            : (score >= 2 ? 'balanced' : 'standard');
        var override = cleanText(signals.override, 30).toLowerCase();
        if (VALID_MODES[override]) {
            mode = override;
            reasons.unshift('manual-override');
        }

        return {
            schema: 'vellumos-client-profile-v1',
            version: 1,
            moduleVersion: VERSION,
            mode: mode,
            override: VALID_MODES[override] ? override : '',
            constrained: mode === 'constrained',
            balanced: mode === 'balanced',
            detectedRaspberryPi: explicitRaspberryPi,
            detectedLinuxArm: linuxArm,
            score: score,
            reasons: reasons,
            pressure: {
                kinds: pressureKinds,
                counts: clone(reportedPressure)
            },
            signals: {
                userAgent: cleanText(signals.userAgent, 1000),
                platform: cleanText(signals.platform, 120),
                architecture: cleanText(signals.architecture, 120),
                model: cleanText(signals.model, 160),
                deviceMemoryGb: memory,
                hardwareConcurrency: cores,
                quotaBytes: quota,
                usageBytes: usage,
                availableBytes: available,
                storageEstimateMs: estimateMs,
                pressureKinds: pressureKinds
            },
            budgets: clone(BUDGETS[mode]),
            detectedAt: Date.now()
        };
    }

    function apply(next, reason) {
        var previousMode = snapshot && snapshot.mode || '';
        lastSignals = Object.assign({}, next || {});
        snapshot = classify(next);
        snapshot.reason = cleanText(reason || 'detect', 80);
        try {
            if (root.document && root.document.documentElement) {
                root.document.documentElement.setAttribute('data-vellum-client-profile', snapshot.mode);
            }
            if (root.document && root.document.body) {
                root.document.body.setAttribute('data-vellum-client-profile', snapshot.mode);
            }
        } catch (_) {}
        if (previousMode !== snapshot.mode) {
            try {
                root.dispatchEvent(new CustomEvent('vellumClientProfileChanged', {
                    detail: clone(snapshot)
                }));
            } catch (_) {}
        }
        return clone(snapshot);
    }

    function collectAsyncSignals(base) {
        var navigatorValue = root.navigator || {};
        var startedAt = Date.now();
        function settleWithin(promise, fallback) {
            return new Promise(function (resolve) {
                var settled = false;
                var timer = setTimeout(function () {
                    if (settled) return;
                    settled = true;
                    resolve(fallback);
                }, ASYNC_SIGNAL_TIMEOUT_MS);
                Promise.resolve(promise).then(function (value) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    resolve(value);
                }).catch(function () {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    resolve(fallback);
                });
            });
        }
        var storagePromise = navigatorValue.storage && typeof navigatorValue.storage.estimate === 'function'
            ? settleWithin(navigatorValue.storage.estimate(), {}).then(function (estimate) {
                return {
                    quotaBytes: Math.max(0, finiteNumber(estimate && estimate.quota, 0)),
                    usageBytes: Math.max(0, finiteNumber(estimate && estimate.usage, 0)),
                    storageEstimateMs: Math.max(0, Date.now() - startedAt)
                };
            })
            : Promise.resolve({});
        var entropyPromise = navigatorValue.userAgentData &&
            typeof navigatorValue.userAgentData.getHighEntropyValues === 'function'
            ? settleWithin(navigatorValue.userAgentData.getHighEntropyValues([
                'architecture',
                'bitness',
                'model',
                'platformVersion'
            ]), {}).then(function (values) {
                return {
                    architecture: cleanText(values && values.architecture, 120),
                    model: cleanText(values && values.model, 160)
                };
            })
            : Promise.resolve({});
        return Promise.all([storagePromise, entropyPromise]).then(function (values) {
            return Object.assign({}, base, values[0] || {}, values[1] || {});
        });
    }

    function refresh(reason) {
        if (refreshPromise) return refreshPromise;
        var base = collectSyncSignals();
        apply(base, reason || 'sync-detect');
        refreshPromise = collectAsyncSignals(base).then(function (signals) {
            signals.pressureKinds = Object.keys(reportedPressure);
            signals.override = readOverride();
            return apply(signals, reason || 'async-detect');
        }).finally(function () {
            refreshPromise = null;
        });
        return refreshPromise;
    }

    function setOverride(mode) {
        var normalized = cleanText(mode, 30).toLowerCase();
        if (normalized && !VALID_MODES[normalized]) return false;
        try {
            if (root.localStorage) {
                if (normalized) root.localStorage.setItem(OVERRIDE_KEY, normalized);
                else root.localStorage.removeItem(OVERRIDE_KEY);
            }
        } catch (_) {}
        refresh('manual-override');
        return true;
    }

    function getAutomaticSnapshot() {
        var signals = Object.assign({}, lastSignals || collectSyncSignals(), { override: '' });
        return clone(classify(signals));
    }

    function reportPressure(kind, details) {
        var normalized = cleanText(kind, 80).toLowerCase();
        if (!normalized) return clone(snapshot);
        reportedPressure[normalized] = Math.max(0, Number(reportedPressure[normalized] || 0)) + 1;
        var signals = Object.assign({}, lastSignals || collectSyncSignals(), {
            pressureKinds: Object.keys(reportedPressure)
        });
        var updated = apply(signals, 'pressure:' + normalized);
        updated.lastPressure = {
            kind: normalized,
            count: reportedPressure[normalized],
            details: details && typeof details === 'object' ? clone(details) : null
        };
        return updated;
    }

    snapshot = classify(collectSyncSignals());
    var api = {
        version: VERSION,
        getSnapshot: function () { return clone(snapshot); },
        getAutomaticSnapshot: getAutomaticSnapshot,
        getOverride: readOverride,
        getBudgets: function () { return clone(snapshot && snapshot.budgets || BUDGETS.standard); },
        isConstrained: function () { return !!(snapshot && snapshot.constrained); },
        refresh: refresh,
        reportPressure: reportPressure,
        setOverride: setOverride,
        _test: {
            classify: classify,
            budgets: clone(BUDGETS)
        }
    };
    root.VellumClientProfile = Object.freeze(api);
    root.VellumClientProfileReady = refresh('startup');
})(typeof self !== 'undefined' ? self : globalThis);
