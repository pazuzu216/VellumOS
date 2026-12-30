(function (global) {
    'use strict';

    const modules = global.VellumWindowModules = global.VellumWindowModules || {};
    let installedApi = null;

    modules.windowLifecycle = Object.freeze({
        install: function (context) {
            if (installedApi) return installedApi;
            context = context || {};
            const PANEL_IDS = Array.isArray(context.panelIds) ? context.panelIds : [];
            const panelUsesOpenClass = context.panelUsesOpenClass;
            const _sendAppLifecycleState = context.sendAppLifecycleState;

            // === WINDOW/TASK RESOURCE LIFECYCLE ===
            function getVellumLifecycleScopeId(panel) {
                if (!panel) return '';
                return String(panel.getAttribute('data-instance-id') || panel.id || '').trim();
            }

            function getVellumLifecyclePanelState(panel) {
                if (!panel) return 'suspended';
                if (panel.classList.contains('app-host-background')) return 'background';
                var loadState = panel.getAttribute && panel.getAttribute('data-vellum-app-load-state');
                if (loadState === 'shell' || loadState === 'hibernated') {
                    return 'suspended';
                }
                if (panel.getAttribute && panel.getAttribute('data-vellum-profile-background') === 'true') {
                    return 'suspended';
                }

                var appFrame = panel.querySelector && panel.querySelector('.app-host-frame');
                if (appFrame && appFrame._popoutWindow && !appFrame._popoutWindow.closed) return 'detached';

                var minimized = !!((panel._minimizeState && panel._minimizeState.isMinimized) ||
                    panel.classList.contains('minimized') || panel.classList.contains('workspace-hidden'));
                if (minimized) return 'suspended';

                if (document.hidden) return 'suspended';

                var display = panel.style && panel.style.display;
                if (display === 'none') return 'suspended';
                try {
                    if (window.getComputedStyle(panel).display === 'none') return 'suspended';
                } catch (_) { }
                if (panelUsesOpenClass(panel) && !panel.classList.contains('open')) return 'suspended';
                return 'active';
            }

            function getVellumLifecyclePanelType(panel) {
                if (!panel || !panel.classList) return 'task';
                if (panel.classList.contains('app-host-background')) return 'background-app';
                if (panel.classList.contains('app-host-panel')) return 'app';
                if (panel.classList.contains('notepad-panel') || panel.classList.contains('paint-panel')) return 'accessory';
                return 'system-panel';
            }

            function getVellumLifecyclePanelLabel(panel, fallback) {
                if (!panel || !panel.querySelector) return fallback || '';
                var heading = panel.querySelector('.panel-header h3, .app-host-header h3, .notepad-header h3, .paint-header h3, h3');
                return String(heading && heading.textContent || fallback || '').trim();
            }

            function ensureVellumPanelLifecycleScope(panel, options) {
                var lifecycle = window.VellumLifecycle;
                var scopeId = getVellumLifecycleScopeId(panel);
                if (!lifecycle || !scopeId || !panel) return null;
                options = options || {};
                var initialState = options.initialState || getVellumLifecyclePanelState(panel);
                var type = options.type || getVellumLifecyclePanelType(panel);
                var scope = lifecycle.createScope(scopeId, {
                    type: type,
                    label: options.label || getVellumLifecyclePanelLabel(panel, scopeId),
                    initialState: initialState,
                    defaultPolicy: options.defaultPolicy || (initialState === 'background' ? 'keep' : 'pause')
                });
                panel._vellumLifecycleScopeId = scopeId;
                panel.setAttribute('data-vellum-lifecycle-scope', scopeId);

                if (!panel._vellumLifecycleObserver && typeof MutationObserver === 'function') {
                    panel._vellumLifecycleObserver = new MutationObserver(function () {
                        syncVellumPanelLifecycle(panel, 'panel-attributes');
                    });
                    panel._vellumLifecycleObserver.observe(panel, {
                        attributes: true,
                        attributeFilter: [
                            'class',
                            'style',
                            'data-vellum-app-load-state',
                            'data-vellum-profile-background'
                        ]
                    });
                }
                return scope;
            }

            function syncVellumPanelLifecycle(panel, reason, forcedState) {
                var scope = ensureVellumPanelLifecycleScope(panel);
                if (!scope) return null;
                var nextState = forcedState || getVellumLifecyclePanelState(panel);
                var previousState = scope.state;
                scope.setState(nextState, reason || 'panel-sync');
                if (panel.classList && (panel.classList.contains('app-host-panel') || panel.classList.contains('app-host-background'))) {
                    var instanceId = getVellumLifecycleScopeId(panel);
                    if (previousState !== nextState || forcedState || reason === 'iframe-load' || reason === 'created') {
                        _sendAppLifecycleState(instanceId, nextState, reason || 'panel-sync');
                    }
                }
                return scope;
            }

            function disposeVellumPanelLifecycle(panel, reason) {
                if (!panel) return false;
                if (panel._vellumLifecycleObserver) {
                    panel._vellumLifecycleObserver.disconnect();
                    panel._vellumLifecycleObserver = null;
                }
                var scopeId = panel._vellumLifecycleScopeId || getVellumLifecycleScopeId(panel);
                if (!scopeId || !window.VellumLifecycle) return false;
                return window.VellumLifecycle.disposeScope(scopeId, reason || 'window-closed');
            }

            function installVellumPanelLifecycleTracking() {
                if (typeof PANEL_IDS !== 'undefined' && Array.isArray(PANEL_IDS)) {
                    PANEL_IDS.forEach(function (panelId) {
                        var panel = document.getElementById(panelId);
                        if (panel && getVellumLifecyclePanelState(panel) === 'active') ensureVellumPanelLifecycleScope(panel);
                    });
                }
                document.querySelectorAll('.app-host-panel, .app-host-background, .notepad-panel, .paint-panel').forEach(function (panel) {
                    ensureVellumPanelLifecycleScope(panel);
                });
            }

            document.addEventListener('visibilitychange', function () {
                document.querySelectorAll('[data-vellum-lifecycle-scope], .app-host-panel, .app-host-background, .notepad-panel, .paint-panel').forEach(function (panel) {
                    if (panel._vellumLifecycleScopeId || getVellumLifecycleScopeId(panel)) {
                        syncVellumPanelLifecycle(panel, document.hidden ? 'document-hidden' : 'document-visible');
                    }
                });
            });

            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', installVellumPanelLifecycleTracking, { once: true });
            } else {
                setTimeout(installVellumPanelLifecycleTracking, 0);
            }

            window.VellumWindowLifecycle = {
                ensure: ensureVellumPanelLifecycleScope,
                sync: syncVellumPanelLifecycle,
                dispose: disposeVellumPanelLifecycle,
                getState: getVellumLifecyclePanelState,
                getScopeId: getVellumLifecycleScopeId
            };

            global.getVellumLifecycleScopeId = getVellumLifecycleScopeId;
            global.getVellumLifecyclePanelState = getVellumLifecyclePanelState;
            global.ensureVellumPanelLifecycleScope = ensureVellumPanelLifecycleScope;
            global.syncVellumPanelLifecycle = syncVellumPanelLifecycle;
            global.disposeVellumPanelLifecycle = disposeVellumPanelLifecycle;
            installedApi = window.VellumWindowLifecycle;
            return installedApi;
        }
    });
})(window);
