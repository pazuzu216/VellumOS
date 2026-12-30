(function (global) {
    'use strict';

    const modules = global.VellumWindowModules = global.VellumWindowModules || {};
    let installedApi = null;

    modules.viewportRecovery = Object.freeze({
        install: function (context) {
            if (installedApi) return installedApi;
            context = context || {};
            const PANEL_IDS = Array.isArray(context.panelIds) ? context.panelIds : [];
            const appStorage = context.appStorage;
            const getWindowStateStorageKey = context.getWindowStateStorageKey;
            const parsePixelValue = context.parsePixelValue;
            const getWindowManagerZoomScale = context.getWindowManagerZoomScale;
            const getPanelSafeTop = context.getPanelSafeTop;
            const saveWindowState = context.saveWindowState;

            // === SHARED VIEWPORT RECOVERY ===
            // Window coordinates in this file are logical CSS pixels. getBoundingClientRect()
            // includes the document zoom, so all viewport comparisons are normalized first.
            const VELLUM_VIEWPORT_MARGIN = 8;
            const VELLUM_FALLBACK_HEADER_HEIGHT = 32;
            const VELLUM_RECOVERY_SELECTOR = [
                '[data-vellum-window="true"]',
                '[data-vellum-overlay="true"]',
                '.notepad-panel',
                '.paint-panel',
                '.web-browser-panel',
                '.documents-panel',
                '.file-manager-panel',
                '.media-player-panel',
                '.app-host-panel',
                '.wg-widget',
                '.desktop-widget',
                '#wizardSidebar'
            ].join(',');

            let vellumViewportRecoveryScheduled = false;
            let vellumViewportRecoveryAllPending = false;
            let vellumViewportRecoveryQueue = new Set();
            let vellumViewportRecoveryOptions = {};

            function getVellumUsableViewport(options) {
                const opts = options || {};
                const margin = Number.isFinite(opts.margin) ? Math.max(0, opts.margin) : VELLUM_VIEWPORT_MARGIN;
                const zoomScale = getWindowManagerZoomScale();
                const rawWidth = document.documentElement.clientWidth || window.innerWidth || 0;
                const rawHeight = document.documentElement.clientHeight || window.innerHeight || 0;
                const viewportWidth = Math.max(1, rawWidth / zoomScale);
                const viewportHeight = Math.max(1, rawHeight / zoomScale);
                const bar = context.getTaskbarInsets ? context.getTaskbarInsets() : null;
                let left = margin + (bar ? bar.left : 0);
                let top = bar ? bar.top + margin : getPanelSafeTop(margin);
                let right = Math.max(left + 1, viewportWidth - margin - (bar ? bar.right : 0));
                let bottom = Math.max(top + 1, viewportHeight - margin - (bar ? bar.bottom : 0));

                // The normal taskbar is part of .app-header. This also handles themes or
                // future layouts that place it independently at another viewport edge.
                const appHeader = document.querySelector('.app-header');
                const taskbar = document.getElementById('taskbarWrapper') || document.getElementById('taskbar');
                if (taskbar && (!appHeader || !appHeader.contains(taskbar))) {
                    const style = window.getComputedStyle(taskbar);
                    const rect = taskbar.getBoundingClientRect();
                    const visible = style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
                    if (visible) {
                        const edgeTolerance = 3;
                        if (rect.bottom >= rawHeight - edgeTolerance && rect.width > rect.height) {
                            bottom = Math.min(bottom, (rect.top / zoomScale) - margin);
                        } else if (rect.top <= edgeTolerance && rect.width > rect.height) {
                            top = Math.max(top, (rect.bottom / zoomScale) + margin);
                        } else if (rect.left <= edgeTolerance) {
                            left = Math.max(left, (rect.right / zoomScale) + margin);
                        } else if (rect.right >= rawWidth - edgeTolerance) {
                            right = Math.min(right, (rect.left / zoomScale) - margin);
                        }
                    }
                }

                right = Math.max(left + 1, right);
                bottom = Math.max(top + 1, bottom);
                return {
                    left: left,
                    top: top,
                    right: right,
                    bottom: bottom,
                    width: right - left,
                    height: bottom - top,
                    zoom: zoomScale
                };
            }

            function getVellumPanelHeader(panel) {
                if (!panel) return null;
                const marked = panel.querySelector('[data-vellum-window-handle="true"]');
                if (marked) return marked;

                const children = panel.children || [];
                for (let i = 0; i < children.length; i += 1) {
                    const child = children[i];
                    const className = typeof child.className === 'string' ? child.className : '';
                    if (/(^|\s)[\w-]*header(?:\s|$)/i.test(className) || child.tagName === 'HEADER') {
                        return child;
                    }
                }

                return panel.querySelector(
                    '.panel-header, .chat-header, .calculator-header, .raw-command-header, ' +
                    '.sheet-header, .documents-header, .app-host-header, .notepad-header, ' +
                    '.paint-header, .web-browser-header, .fm-header, .wizard-header'
                );
            }

            function isVellumViewportOverlay(panel) {
                return !!(panel && (
                    panel.dataset.vellumOverlay === 'true' ||
                    panel.classList.contains('wg-widget') ||
                    panel.classList.contains('desktop-widget')
                ));
            }

            function isVellumViewportRecoveryExcluded(panel) {
                if (!panel || panel.dataset.vellumViewportRecovery === 'ignore') return true;
                if (panel.dataset.vellumTiled === 'true') return true;
                if (panel.classList.contains('panel-maximized') || panel.classList.contains('maximized')) return true;
                if (panel.classList.contains('fullscreen') || panel.classList.contains('full-screen')) return true;
                if (panel.classList.contains('screensaver') || panel.id === 'screensaverOverlay') return true;
                const fullscreenElement = document.fullscreenElement;
                return !!(fullscreenElement && (fullscreenElement === panel || panel.contains(fullscreenElement)));
            }

            function isVellumViewportElementVisible(panel) {
                if (!panel || !panel.isConnected) return false;
                if (panel.classList.contains('workspace-hidden') || panel.classList.contains('minimized')) return false;
                if (panel._minimizeState && panel._minimizeState.isMinimized) return false;
                const style = window.getComputedStyle(panel);
                if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
                const rect = panel.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            }

            function getVellumLogicalRect(element) {
                const zoomScale = getWindowManagerZoomScale();
                const rect = element.getBoundingClientRect();
                return {
                    left: rect.left / zoomScale,
                    top: rect.top / zoomScale,
                    right: rect.right / zoomScale,
                    bottom: rect.bottom / zoomScale,
                    width: rect.width / zoomScale,
                    height: rect.height / zoomScale
                };
            }

            function setVellumElementViewportPosition(element, viewportLeft, viewportTop) {
                if (!element || !Number.isFinite(viewportLeft) || !Number.isFinite(viewportTop)) return false;
                const currentRect = getVellumLogicalRect(element);
                if (Math.abs(currentRect.left - viewportLeft) < 0.5 && Math.abs(currentRect.top - viewportTop) < 0.5) {
                    return false;
                }

                const zoomScale = getWindowManagerZoomScale();
                const computed = window.getComputedStyle(element);
                const isFixed = computed.position === 'fixed';
                const offsetParent = isFixed ? null : element.offsetParent;
                let originLeft = 0;
                let originTop = 0;
                let scrollLeft = 0;
                let scrollTop = 0;

                if (offsetParent) {
                    const parentRect = offsetParent.getBoundingClientRect();
                    originLeft = (parentRect.left / zoomScale) + (offsetParent.clientLeft || 0);
                    originTop = (parentRect.top / zoomScale) + (offsetParent.clientTop || 0);
                    scrollLeft = offsetParent.scrollLeft || 0;
                    scrollTop = offsetParent.scrollTop || 0;
                }

                element.style.left = Math.round(viewportLeft - originLeft + scrollLeft) + 'px';
                element.style.top = Math.round(viewportTop - originTop + scrollTop) + 'px';
                element.style.right = 'auto';
                element.style.bottom = 'auto';
                element.style.transform = 'none';
                return true;
            }

            function setVellumRenderedSize(panel, renderedWidth, renderedHeight) {
                const zoomScale = getWindowManagerZoomScale();
                const rect = panel.getBoundingClientRect();
                const computed = window.getComputedStyle(panel);
                let changed = false;

                if (Number.isFinite(renderedWidth) && renderedWidth > 0 && Math.abs((rect.width / zoomScale) - renderedWidth) > 0.5) {
                    const computedWidth = parseFloat(computed.width);
                    const chromeWidth = Number.isFinite(computedWidth) ? Math.max(0, (rect.width / zoomScale) - computedWidth) : 0;
                    panel.style.width = Math.max(1, Math.floor(renderedWidth - chromeWidth)) + 'px';
                    changed = true;
                }
                if (Number.isFinite(renderedHeight) && renderedHeight > 0 && Math.abs((rect.height / zoomScale) - renderedHeight) > 0.5) {
                    const computedHeight = parseFloat(computed.height);
                    const chromeHeight = Number.isFinite(computedHeight) ? Math.max(0, (rect.height / zoomScale) - computedHeight) : 0;
                    panel.style.height = Math.max(1, Math.floor(renderedHeight - chromeHeight)) + 'px';
                    changed = true;
                }
                return changed;
            }

            function resizeVellumOversizedPanel(panel, bounds) {
                const rect = getVellumLogicalRect(panel);
                if (rect.width <= bounds.width + 0.5 && rect.height <= bounds.height + 0.5) return false;

                const isSheetPanel = panel.id === 'sheetContainerFront' ||
                    panel.id === 'sheetContainerBack' || panel.id === 'sheetContainerMonster';
                const scale = isSheetPanel
                    ? Math.min(1, bounds.width / rect.width, bounds.height / rect.height)
                    : 1;
                const targetWidth = isSheetPanel
                    ? Math.max(1, rect.width * scale)
                    : Math.max(1, Math.min(rect.width, bounds.width));
                const targetHeight = isSheetPanel
                    ? Math.max(1, rect.height * scale)
                    : Math.max(1, Math.min(rect.height, bounds.height));
                const changed = setVellumRenderedSize(panel, targetWidth, targetHeight);

                if (changed && isSheetPanel) {
                    const header = getVellumPanelHeader(panel);
                    const headerHeight = header ? getVellumLogicalRect(header).height : 0;
                    const contentHeight = Math.max(1, targetHeight - headerHeight);
                    const contentWrapper = panel.querySelector('.sheet-content-wrapper');
                    const sheetPage = panel.querySelector('.sheet-page');
                    const sheetBackground = panel.querySelector('.sheet-background');
                    const image = panel.querySelector('.sheet-background img');
                    if (contentWrapper) {
                        contentWrapper.style.width = targetWidth + 'px';
                        contentWrapper.style.height = contentHeight + 'px';
                    }
                    if (sheetPage) {
                        sheetPage.style.width = targetWidth + 'px';
                        sheetPage.style.height = contentHeight + 'px';
                        sheetPage.style.maxWidth = 'none';
                    }
                    if (sheetBackground) {
                        sheetBackground.style.width = targetWidth + 'px';
                        sheetBackground.style.height = contentHeight + 'px';
                    }
                    if (image) {
                        image.style.width = targetWidth + 'px';
                        image.style.minWidth = targetWidth + 'px';
                        image.style.maxWidth = 'none';
                        image.style.height = 'auto';
                    }
                    requestAnimationFrame(function () {
                        if (typeof scaleSheetFields === 'function') scaleSheetFields();
                    });
                }

                return changed;
            }

            function persistRecoveredVellumElement(panel) {
                if (!panel) return;
                try {
                    if (panel.classList.contains('notepad-panel') && typeof saveAllNotepadInstances === 'function') {
                        saveAllNotepadInstances();
                    } else if (panel.classList.contains('paint-panel') && typeof saveAllPaintInstances === 'function') {
                        saveAllPaintInstances();
                    } else if (panel.classList.contains('app-host-panel') && typeof saveAppHostInstances === 'function') {
                        saveAppHostInstances();
                    } else if (panel.classList.contains('wg-widget') && typeof saveWidgets === 'function') {
                        saveWidgets();
                    } else if (!isVellumViewportOverlay(panel) && panel.id && typeof saveWindowState === 'function') {
                        saveWindowState(panel.id);
                    }
                } catch (e) {
                    // Window recovery must not fail because one optional persistence layer is unavailable.
                }
            }

            function recoverVellumWindow(panel, options) {
                const opts = options || {};
                if (!isVellumViewportElementVisible(panel) || isVellumViewportRecoveryExcluded(panel)) return false;

                const bounds = opts.bounds || getVellumUsableViewport();
                let changed = resizeVellumOversizedPanel(panel, bounds);
                let rect = getVellumLogicalRect(panel);
                const keepFullyVisible = opts.forceFull === true ||
                    panel.dataset.vellumViewportRecovery === 'full' ||
                    isVellumViewportOverlay(panel);
                const maxLeft = Math.max(bounds.left, bounds.right - rect.width);
                let desiredLeft = Math.min(Math.max(rect.left, bounds.left), maxLeft);
                let desiredTop = rect.top;

                if (keepFullyVisible) {
                    const maxTop = Math.max(bounds.top, bounds.bottom - rect.height);
                    desiredTop = Math.min(Math.max(rect.top, bounds.top), maxTop);
                } else {
                    const header = getVellumPanelHeader(panel);
                    let headerTop = rect.top;
                    let headerBottom = Math.min(rect.bottom, rect.top + VELLUM_FALLBACK_HEADER_HEIGHT);
                    if (header) {
                        const headerRect = getVellumLogicalRect(header);
                        if (headerRect.height > 0) {
                            headerTop = headerRect.top;
                            headerBottom = headerRect.bottom;
                        }
                    }
                    if (headerTop < bounds.top) {
                        desiredTop += bounds.top - headerTop;
                    } else if (headerBottom > bounds.bottom) {
                        desiredTop -= headerBottom - bounds.bottom;
                    }
                }

                if (setVellumElementViewportPosition(panel, desiredLeft, desiredTop)) changed = true;
                if (changed && opts.save === true) persistRecoveredVellumElement(panel);
                return changed;
            }

            function collectVellumViewportElements() {
                const elements = [];
                const seen = new Set();
                const add = function (panel) {
                    if (!panel || seen.has(panel)) return;
                    seen.add(panel);
                    elements.push(panel);
                };

                if (Array.isArray(PANEL_IDS)) {
                    PANEL_IDS.forEach(function (id) { add(document.getElementById(id)); });
                }
                document.querySelectorAll(VELLUM_RECOVERY_SELECTOR).forEach(add);
                add(document.getElementById('documentsPanel'));
                return elements;
            }

            function recoverVellumElements(elements, options) {
                const opts = options || {};
                const bounds = getVellumUsableViewport();
                const maximizedBounds = getVellumUsableViewport({ margin: 0 });
                for (const dimension of ['left', 'top', 'width', 'height']) {
                    const property = '--vellum-app-maximized-' + dimension;
                    const value = maximizedBounds[dimension] + 'px';
                    if (document.documentElement.style.getPropertyValue(property) !== value) {
                        document.documentElement.style.setProperty(property, value);
                    }
                }
                let changedCount = 0;
                let cascadeIndex = 0;

                elements.forEach(function (panel) {
                    if (!isVellumViewportElementVisible(panel) || isVellumViewportRecoveryExcluded(panel)) return;
                    let cascadeChanged = false;
                    if (opts.cascade === true && !isVellumViewportOverlay(panel)) {
                        cascadeChanged = resizeVellumOversizedPanel(panel, bounds);
                        const rect = getVellumLogicalRect(panel);
                        const maxLeft = Math.max(bounds.left, bounds.right - rect.width);
                        const maxTop = Math.max(bounds.top, bounds.bottom - rect.height);
                        const offset = (cascadeIndex % 10) * 24;
                        const desiredLeft = Math.min(bounds.left + offset, maxLeft);
                        const desiredTop = Math.min(bounds.top + offset, maxTop);
                        cascadeChanged = setVellumElementViewportPosition(panel, desiredLeft, desiredTop) || cascadeChanged;
                        cascadeIndex += 1;
                    }
                    const recovered = recoverVellumWindow(panel, {
                        bounds: bounds,
                        forceFull: opts.forceFull === true,
                        save: false
                    });
                    if (cascadeChanged || recovered) {
                        changedCount += 1;
                        if (opts.save === true) persistRecoveredVellumElement(panel);
                    }
                });

                return changedCount;
            }

            function recoverAllVellumWindows(options) {
                return recoverVellumElements(collectVellumViewportElements(), options || {});
            }

            function scheduleVellumViewportRecovery(panel, options) {
                if (panel) {
                    vellumViewportRecoveryQueue.add(panel);
                } else {
                    vellumViewportRecoveryAllPending = true;
                }
                const opts = options || {};
                vellumViewportRecoveryOptions.save = vellumViewportRecoveryOptions.save === true || opts.save === true;
                vellumViewportRecoveryOptions.forceFull = vellumViewportRecoveryOptions.forceFull === true || opts.forceFull === true;
                if (vellumViewportRecoveryScheduled) return;

                vellumViewportRecoveryScheduled = true;
                requestAnimationFrame(function () {
                    requestAnimationFrame(function () {
                        const recoverAll = vellumViewportRecoveryAllPending;
                        const queued = Array.from(vellumViewportRecoveryQueue);
                        const runOptions = vellumViewportRecoveryOptions;
                        vellumViewportRecoveryAllPending = false;
                        vellumViewportRecoveryQueue.clear();
                        vellumViewportRecoveryOptions = {};
                        vellumViewportRecoveryScheduled = false;

                        const targets = recoverAll ? collectVellumViewportElements() : queued;
                        recoverVellumElements(targets, runOptions);

                        // A second pass catches panels whose content or opening transition
                        // determines the final rendered size after the first animation frames.
                        setTimeout(function () {
                            recoverVellumElements(targets.filter(function (target) { return target && target.isConnected; }), runOptions);
                        }, 180);
                    });
                });
            }

            function restoreStoredWindowGeometry(panel) {
                if (!panel || !panel.id || panel.dataset.vellumWindowGeometryRestored === 'true') return false;
                panel.dataset.vellumWindowGeometryRestored = 'true';
                try {
                    const stored = appStorage.getItem(getWindowStateStorageKey());
                    if (!stored) return false;
                    const state = JSON.parse(stored)[panel.id];
                    if (!state) return false;
                    if (state.width) panel.style.width = state.width;
                    if (state.height) panel.style.height = state.height;
                    if (state.left) panel.style.left = state.left;
                    if (state.top) panel.style.top = state.top;
                    if (state.left || state.top) {
                        panel.style.right = 'auto';
                        panel.style.bottom = 'auto';
                        panel.style.transform = 'none';
                    }
                    return true;
                } catch (e) {
                    return false;
                }
            }

            function bindVellumWindowRecoveryMenu() {
                const button = document.getElementById('recoverAllWindows');
                if (!button || button.dataset.vellumRecoveryBound === 'true') return;
                button.dataset.vellumRecoveryBound = 'true';
                button.addEventListener('click', function () {
                    window.recoverAllVellumWindowsToScreen();
                });
            }

            window.getVellumUsableViewport = getVellumUsableViewport;
            window.ensureVellumWindowVisible = function (panelOrId, options) {
                const panel = typeof panelOrId === 'string' ? document.getElementById(panelOrId) : panelOrId;
                return recoverVellumWindow(panel, options || {});
            };
            window.recoverAllVellumWindows = recoverAllVellumWindows;
            window.recoverAllVellumWindowsToScreen = function () {
                const changedCount = recoverAllVellumWindows({ forceFull: true, cascade: true, save: true });
                if (typeof updateScrollableArea === 'function') updateScrollableArea();
                if (window.showExperienceNotification) {
                    const message = changedCount > 0
                        ? (changedCount === 1 ? '1 vindu ble hentet tilbake.' : changedCount + ' vinduer ble hentet tilbake.')
                        : 'Alle vinduer er allerede tilgjengelige.';
                    window.showExperienceNotification(message, '#2f6f9f', 'white', 2200);
                }
                return changedCount;
            };

            function getPanelCurrentTop(panel) {
                if (!panel) return null;
                const inlineTop = parsePixelValue(panel.style.top);
                if (inlineTop !== null) return inlineTop;

                const rect = panel.getBoundingClientRect();
                if (!rect || !Number.isFinite(rect.top)) return null;

                const zoomScale = getWindowManagerZoomScale();
                return Math.round(rect.top / zoomScale);
            }

            function clampPanelTopToSafeArea(panel, options) {
                if (!panel || panel.classList.contains('panel-maximized') || panel.classList.contains('maximized')) {
                    return false;
                }

                const currentTop = getPanelCurrentTop(panel);
                const safeTop = getPanelSafeTop();
                if (currentTop === null || currentTop >= safeTop) {
                    return false;
                }

                panel.style.top = safeTop + 'px';
                panel.style.bottom = 'auto';
                panel.style.transform = 'none';

                if (options && options.save && panel.id && typeof saveWindowState === 'function') {
                    saveWindowState(panel.id);
                }
                return true;
            }

            window.ensurePanelTitleBarUsable = function (panelOrId, options) {
                const panel = typeof panelOrId === 'string' ? document.getElementById(panelOrId) : panelOrId;
                return recoverVellumWindow(panel, options || {});
            };

            function clampPanelPositionFromState(panel, state) {
                if (!panel || !state) return null;

                const left = parsePixelValue(state.left);
                let top = parsePixelValue(state.top);

                if (left === null && top === null) return null;

                if (top !== null) top = Math.max(top, getPanelSafeTop());

                return { left, top };
            }

            global.recoverVellumWindow = recoverVellumWindow;
            global.scheduleVellumViewportRecovery = scheduleVellumViewportRecovery;
            global.restoreStoredWindowGeometry = restoreStoredWindowGeometry;
            global.persistRecoveredVellumElement = persistRecoveredVellumElement;
            global.bindVellumWindowRecoveryMenu = bindVellumWindowRecoveryMenu;
            global.clampPanelPositionFromState = clampPanelPositionFromState;
            installedApi = Object.freeze({
                getUsableViewport: getVellumUsableViewport,
                ensureVisible: recoverVellumWindow,
                recoverAll: recoverAllVellumWindows,
                schedule: scheduleVellumViewportRecovery,
                restoreStoredGeometry: restoreStoredWindowGeometry,
                persistRecovered: persistRecoveredVellumElement,
                bindRecoveryMenu: bindVellumWindowRecoveryMenu,
                clampPositionFromState: clampPanelPositionFromState
            });
            return installedApi;
        }
    });
})(window);
