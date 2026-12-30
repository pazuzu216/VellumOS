(function (root) {
    'use strict';

    if (!root || root.AudiobookPlaybackPolicy) return;

    var MB = 1024 * 1024;
    var HARD_MAX_FALLBACK_BYTES = 8 * MB;
    var BALANCED_MAX_FALLBACK_BYTES = 4 * MB;
    var FALLBACK_SAFE_FAILURES = {
        network: true,
        'stream-unavailable': true
    };

    function finiteNumber(value, fallback) {
        value = Number(value);
        return isFinite(value) ? value : fallback;
    }

    function getProfileApi() {
        if (root.VellumClientProfile) return root.VellumClientProfile;
        try {
            if (root.parent && root.parent !== root && root.parent.VellumClientProfile) {
                return root.parent.VellumClientProfile;
            }
        } catch (_) {}
        return null;
    }

    function detectFallbackProfile() {
        var navigatorValue = root.navigator || {};
        var userAgentData = navigatorValue.userAgentData || {};
        var identity = [
            navigatorValue.userAgent,
            userAgentData.platform || navigatorValue.platform,
            userAgentData.architecture,
            userAgentData.model
        ].join(' ').toLowerCase();
        var explicitPi = /raspberry|\brpi\b|bcm27/.test(identity);
        var linuxArm = identity.indexOf('linux') !== -1 &&
            /aarch64|arm64|armv\d*|\barm\b/.test(identity) &&
            identity.indexOf('android') === -1;
        var memory = Math.max(0, finiteNumber(navigatorValue.deviceMemory, 0));
        var cores = Math.max(0, Math.floor(finiteNumber(navigatorValue.hardwareConcurrency, 0)));
        var constrained = explicitPi || linuxArm ||
            (memory > 0 && memory <= 2) ||
            (cores > 0 && cores <= 2);
        return {
            mode: constrained ? 'constrained' : 'standard',
            constrained: constrained,
            budgets: {}
        };
    }

    function getClientProfile() {
        var api = getProfileApi();
        if (api && typeof api.getSnapshot === 'function') {
            try {
                return api.getSnapshot() || detectFallbackProfile();
            } catch (_) {}
        }
        return detectFallbackProfile();
    }

    function getFallbackLimit(profileInput) {
        var profile = profileInput || getClientProfile();
        var mode = String(profile && profile.mode || '').toLowerCase();
        if (profile && profile.constrained || mode === 'constrained') return 0;
        var configured = finiteNumber(
            profile && profile.budgets && profile.budgets.legacyMediaFallbackMaxBytes,
            -1
        );
        if (configured >= 0) return Math.min(HARD_MAX_FALLBACK_BYTES, Math.floor(configured));
        return mode === 'balanced' ? BALANCED_MAX_FALLBACK_BYTES : HARD_MAX_FALLBACK_BYTES;
    }

    function evaluateLegacyFallback(entry, failureKind, profileInput) {
        var profile = profileInput || getClientProfile();
        var mode = String(profile && profile.mode || 'standard').toLowerCase();
        var constrained = !!(profile && profile.constrained) || mode === 'constrained';
        var kind = String(failureKind || 'unknown').trim().toLowerCase();
        var size = Math.floor(finiteNumber(entry && entry.size, 0));
        var limitBytes = getFallbackLimit(profile);
        var base = {
            allowed: false,
            reason: '',
            mode: mode || 'standard',
            failureKind: kind,
            size: size,
            limitBytes: limitBytes
        };

        if (constrained || limitBytes <= 0) {
            base.reason = 'constrained-client';
            return base;
        }
        if (!FALLBACK_SAFE_FAILURES[kind]) {
            base.reason = kind === 'decode' || kind === 'unsupported'
                ? 'codec-failure'
                : 'unsafe-failure';
            return base;
        }
        if (!Number.isSafeInteger(size) || size <= 0) {
            base.reason = 'unknown-size';
            return base;
        }
        if (size > limitBytes) {
            base.reason = 'file-too-large';
            return base;
        }
        base.allowed = true;
        base.reason = 'small-file';
        return base;
    }

    function classifyMediaError(mediaError) {
        var code = Math.floor(finiteNumber(mediaError && mediaError.code, 0));
        if (code === 1) {
            return { kind: 'aborted', message: 'Audio loading was interrupted.' };
        }
        if (code === 2) {
            return {
                kind: 'network',
                message: 'Network error while streaming audio. Check the connection and that TSim/Caddy can read the file.'
            };
        }
        if (code === 3) {
            return {
                kind: 'decode',
                message: 'Codec/decode error. The browser received the audio but could not decode it.'
            };
        }
        if (code === 4) {
            return {
                kind: 'unsupported',
                message: 'Unsupported audio format or codec. This browser cannot play the supplied media stream.'
            };
        }
        return { kind: 'unknown', message: 'The browser reported an unknown audio playback error.' };
    }

    function formatBytes(bytes) {
        var value = Math.max(0, finiteNumber(bytes, 0));
        if (value >= MB) return (value / MB).toFixed(value >= 10 * MB ? 0 : 1) + ' MB';
        if (value >= 1024) return Math.ceil(value / 1024) + ' KB';
        return Math.floor(value) + ' bytes';
    }

    root.AudiobookPlaybackPolicy = Object.freeze({
        version: '1.0.0',
        hardMaxFallbackBytes: HARD_MAX_FALLBACK_BYTES,
        getClientProfile: getClientProfile,
        getFallbackLimit: getFallbackLimit,
        evaluateLegacyFallback: evaluateLegacyFallback,
        classifyMediaError: classifyMediaError,
        formatBytes: formatBytes
    });
})(typeof self !== 'undefined' ? self : globalThis);
