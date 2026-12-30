(function (root) {
    'use strict';

    if (!root || root.startAliensNoiseLoop) return;

    var lifecycleScope = root.VellumAppLifecycle
        ? root.VellumAppLifecycle.createScope('aliens-noise')
        : null;
    var nativeTimer = 0;
    var desired = false;
    var callback = null;

    function stopNativeNoise() {
        if (nativeTimer) root.clearInterval(nativeTimer);
        if (root.inter1 && root.inter1 !== nativeTimer) root.clearInterval(root.inter1);
        nativeTimer = 0;
        root.inter1 = 0;
    }

    function startNativeNoise() {
        stopNativeNoise();
        if (!desired || typeof callback !== 'function') return;
        if (root.VellumAppLifecycle) {
            var currentState = root.VellumAppLifecycle.getState();
            if (currentState !== 'active' && currentState !== 'detached') return;
        }
        nativeTimer = root.setInterval(function () { callback(); }, 50);
        root.inter1 = nativeTimer;
    }

    root.startAliensNoiseLoop = function (nextCallback) {
        callback = typeof nextCallback === 'function' ? nextCallback : root.noise;
        desired = typeof callback === 'function';
        startNativeNoise();
        return root.inter1;
    };

    root.stopAliensNoiseLoop = function () {
        desired = false;
        stopNativeNoise();
    };

    if (lifecycleScope) {
        lifecycleScope.custom({
            start: startNativeNoise,
            stop: stopNativeNoise,
            dispose: function () {
                desired = false;
                stopNativeNoise();
            }
        }, {
            kind: 'interval',
            label: 'Aliens CRT noise',
            policy: 'pause'
        });
    }
})(typeof window !== 'undefined' ? window : this);
