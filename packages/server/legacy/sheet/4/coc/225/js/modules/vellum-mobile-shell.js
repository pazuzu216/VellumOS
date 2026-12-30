(function (root) {
    'use strict';

    if (root.VellumMobileShell) return;

    var MOBILE_CLASS = 'vellum-mobile-mode';
    var ACTIVE_CLASS = 'vellum-mobile-active-window';
    var HIDDEN_CLASS = 'vellum-mobile-window-hidden';
    var MANAGED_ATTRIBUTE = 'data-vellum-mobile-window';
    var state = {
        initialized: false,
        enabled: false,
        activePanelId: '',
        history: [],
        taskObserver: null,
        startObserver: null,
        viewportBaseline: 0,
        viewportWidth: 0,
        layoutHeight: 0,
        layoutWidth: 0,
        syncTimer: 0,
        pendingFocusPanelId: '',
        startRoot: null,
        startCurrent: null,
        startTitle: 'Start',
        startStack: []
    };

    function getForcedMode() {
        try {
            var value = new URL(root.location.href).searchParams.get('vellumMobile');
            if (value === '1' || value === 'true') return true;
            if (value === '0' || value === 'false') return false;
        } catch (_) {
            // Use automatic detection when URL parsing is unavailable.
        }
        return null;
    }

    function shouldUseMobileMode() {
        var forced = getForcedMode();
        if (forced !== null) return forced;
        var touch = ('ontouchstart' in root) || Number(root.navigator && root.navigator.maxTouchPoints || 0) > 0;
        var coarse = false;
        try {
            coarse = !!root.matchMedia && root.matchMedia('(pointer: coarse)').matches;
        } catch (_) {
            coarse = false;
        }
        return (touch || coarse) && root.innerWidth <= 1024;
    }

    function taskbarEntries() {
        var taskbar = root.document.getElementById('taskbar');
        return taskbar ? Array.prototype.slice.call(taskbar.querySelectorAll('.taskbar-entry[data-panel-id]')) : [];
    }

    function panelForEntry(entry) {
        if (!entry) return null;
        var panelId = String(entry.getAttribute('data-panel-id') || '').trim();
        return panelId ? root.document.getElementById(panelId) : null;
    }

    function entryForPanel(panelId) {
        var entries = taskbarEntries();
        for (var i = 0; i < entries.length; i += 1) {
            if (entries[i].getAttribute('data-panel-id') === panelId) return entries[i];
        }
        return null;
    }

    function isMinimized(panel) {
        return !!(panel && (
            panel.classList.contains('minimized') ||
            (panel._minimizeState && panel._minimizeState.isMinimized)
        ));
    }

    function markManagedPanels() {
        var panelIds = {};
        taskbarEntries().forEach(function (entry) {
            var panel = panelForEntry(entry);
            if (!panel || !panel.id) return;
            panelIds[panel.id] = true;
            if (panel.getAttribute(MANAGED_ATTRIBUTE) !== 'true') {
                panel.setAttribute(MANAGED_ATTRIBUTE, 'true');
            }
        });

        root.document.querySelectorAll('[' + MANAGED_ATTRIBUTE + '="true"]').forEach(function (panel) {
            if (panelIds[panel.id]) return;
            panel.removeAttribute(MANAGED_ATTRIBUTE);
            if (panel.classList.contains(ACTIVE_CLASS) || panel.classList.contains(HIDDEN_CLASS)) {
                panel.classList.remove(ACTIVE_CLASS, HIDDEN_CLASS);
            }
        });
    }

    function postViewportToActiveApp() {
        if (!state.enabled || !state.activePanelId) return;
        var panel = root.document.getElementById(state.activePanelId);
        var frame = panel && panel.querySelector('iframe');
        if (!frame || !frame.contentWindow) return;
        try {
            frame.contentWindow.postMessage({
                type: 'coc-host-viewport',
                mode: 'mobile',
                width: root.innerWidth,
                height: root.visualViewport ? root.visualViewport.height : root.innerHeight
            }, '*');
        } catch (_) {
            // Sandboxed or cross-origin apps may reject host messages.
        }
    }

    function updateNavigationState() {
        var startDropdown = root.document.querySelector('.start-dropdown');
        var tasksPanel = root.document.getElementById('vellumMobileTasksPanel');
        var startButton = root.document.getElementById('vellumMobileStart');
        var tasksButton = root.document.getElementById('vellumMobileTasks');
        var homeButton = root.document.getElementById('vellumMobileHome');
        var backButton = root.document.getElementById('vellumMobileBack');
        var count = taskbarEntries().length;

        if (startButton) {
            var startExpanded = startDropdown && startDropdown.classList.contains('show') ? 'true' : 'false';
            if (startButton.getAttribute('aria-expanded') !== startExpanded) {
                startButton.setAttribute('aria-expanded', startExpanded);
            }
        }
        if (tasksButton) {
            var tasksExpanded = tasksPanel && !tasksPanel.hidden ? 'true' : 'false';
            if (tasksButton.getAttribute('aria-expanded') !== tasksExpanded) {
                tasksButton.setAttribute('aria-expanded', tasksExpanded);
            }
            var countNode = tasksButton.querySelector('.vellum-mobile-nav-count');
            if (countNode) {
                var countText = String(count);
                if (countNode.textContent !== countText) countNode.textContent = countText;
                if (countNode.hidden !== (count === 0)) countNode.hidden = count === 0;
            }
        }
        if (homeButton) {
            var homePressed = state.activePanelId ? 'false' : 'true';
            if (homeButton.getAttribute('aria-pressed') !== homePressed) {
                homeButton.setAttribute('aria-pressed', homePressed);
            }
        }
        if (backButton) {
            var backDisabled = state.history.length === 0 &&
                !(startDropdown && startDropdown.classList.contains('show')) &&
                !(tasksPanel && !tasksPanel.hidden);
            if (backButton.disabled !== backDisabled) backButton.disabled = backDisabled;
        }
    }

    function applyWindowClasses() {
        markManagedPanels();
        if (!state.enabled) {
            if (root.document.body.classList.contains('vellum-mobile-home')) {
                root.document.body.classList.remove('vellum-mobile-home');
            }
            root.document.querySelectorAll('[' + MANAGED_ATTRIBUTE + '="true"]').forEach(function (panel) {
                panel.removeAttribute(MANAGED_ATTRIBUTE);
                if (panel.classList.contains(ACTIVE_CLASS) || panel.classList.contains(HIDDEN_CLASS)) {
                    panel.classList.remove(ACTIVE_CLASS, HIDDEN_CLASS);
                }
            });
            taskbarEntries().forEach(function (entry) {
                if (entry.classList.contains('vellum-mobile-current-task')) {
                    entry.classList.remove('vellum-mobile-current-task');
                }
            });
            updateNavigationState();
            return;
        }
        var activePanel = state.activePanelId
            ? root.document.getElementById(state.activePanelId)
            : null;
        var activeExists = !!(
            activePanel &&
            entryForPanel(state.activePanelId) &&
            !isMinimized(activePanel)
        );
        if (!activeExists) state.activePanelId = '';

        root.document.body.classList.toggle('vellum-mobile-home', !state.activePanelId);
        root.document.querySelectorAll('[' + MANAGED_ATTRIBUTE + '="true"]').forEach(function (panel) {
            var active = !!state.activePanelId && panel.id === state.activePanelId;
            panel.classList.toggle(ACTIVE_CLASS, active);
            panel.classList.toggle(HIDDEN_CLASS, !active);
        });
        taskbarEntries().forEach(function (entry) {
            entry.classList.toggle('vellum-mobile-current-task', entry.getAttribute('data-panel-id') === state.activePanelId);
        });
        updateNavigationState();
        postViewportToActiveApp();
    }

    function closeStartMenu() {
        if (typeof root.closeVellumStartMenu === 'function') {
            root.closeVellumStartMenu();
        } else {
            var dropdown = root.document.querySelector('.start-dropdown');
            if (dropdown) dropdown.classList.remove('show', 'open');
        }
        root.document.body.classList.remove('vellum-mobile-start-open');
        resetMobileStartLauncher();
    }

    function closeTasks() {
        var panel = root.document.getElementById('vellumMobileTasksPanel');
        if (panel) panel.hidden = true;
        root.document.body.classList.remove('vellum-mobile-tasks-open');
        updateNavigationState();
    }

    function rememberPanel(panelId) {
        if (!panelId) return;
        if (state.history[state.history.length - 1] === panelId) return;
        state.history.push(panelId);
        if (state.history.length > 20) state.history.shift();
    }

    function setActivePanel(panelId, options) {
        if (!state.enabled) return false;
        var opts = options || {};
        var normalizedId = String(panelId || '').trim();
        if (normalizedId && !entryForPanel(normalizedId)) normalizedId = '';

        if (!opts.fromHistory && state.activePanelId && state.activePanelId !== normalizedId) {
            rememberPanel(state.activePanelId);
        }
        state.activePanelId = normalizedId;
        closeTasks();
        closeStartMenu();
        applyWindowClasses();
        return !!normalizedId;
    }

    function restoreAndFocusPanel(panelId, options) {
        var panel = root.document.getElementById(panelId);
        if (!state.enabled || !panel || !entryForPanel(panelId)) return false;

        setActivePanel(panelId, options);
        if (isMinimized(panel)) {
            var minimizeButton = panel.querySelector('.btn-minimize');
            if (minimizeButton) {
                minimizeButton.click();
                return true;
            }
            panel.classList.remove('minimized');
            if (panel._minimizeState) panel._minimizeState.isMinimized = false;
        }

        if (panel.style.display === 'none') panel.style.removeProperty('display');
        if (panel.classList.contains('app-host-panel')) panel.classList.add('open');
        if (typeof root.bringToFront === 'function') root.bringToFront(panel);
        return true;
    }

    function handleMobileMinimizeCapture(event) {
        if (!state.enabled || !event || !event.target || !event.target.closest) return;
        var button = event.target.closest('.btn-minimize');
        if (!button) return;
        var panel = button.closest('[' + MANAGED_ATTRIBUTE + '="true"]');
        if (!panel || panel.id !== state.activePanelId) return;

        root.setTimeout(function () {
            if (!state.enabled || !panel.isConnected) return;
            if (isMinimized(panel)) {
                showHome();
                return;
            }
            if (entryForPanel(panel.id)) setActivePanel(panel.id);
        }, 0);
    }

    function frontmostPanelId() {
        var candidates = taskbarEntries().map(panelForEntry).filter(Boolean).filter(function (panel) {
            return !isMinimized(panel);
        });
        candidates.sort(function (left, right) {
            return (parseInt(right.style.zIndex, 10) || 0) - (parseInt(left.style.zIndex, 10) || 0);
        });
        return candidates.length ? candidates[0].id : '';
    }

    function showHome(options) {
        var opts = options || {};
        if (!state.enabled) return false;
        if (!opts.fromHistory && state.activePanelId) rememberPanel(state.activePanelId);
        state.pendingFocusPanelId = '';
        state.activePanelId = '';
        closeTasks();
        closeStartMenu();
        applyWindowClasses();
        return true;
    }

    function goBack(event) {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
        }
        var startDropdown = root.document.querySelector('.start-dropdown');
        var tasksPanel = root.document.getElementById('vellumMobileTasksPanel');
        if (startDropdown && startDropdown.classList.contains('show')) {
            if (navigateMobileStartBack()) {
                updateNavigationState();
                return;
            }
            closeStartMenu();
            updateNavigationState();
            return;
        }
        if (tasksPanel && !tasksPanel.hidden) {
            closeTasks();
            return;
        }
        while (state.history.length) {
            var panelId = state.history.pop();
            if (panelId && entryForPanel(panelId)) {
                restoreAndFocusPanel(panelId, { fromHistory: true });
                return;
            }
        }
        showHome({ fromHistory: true });
    }

    function renderTasks() {
        var list = root.document.getElementById('vellumMobileTaskList');
        var count = root.document.getElementById('vellumMobileTaskCount');
        if (!list) return;
        list.textContent = '';
        var entries = taskbarEntries();
        if (count) count.textContent = entries.length + (entries.length === 1 ? ' open window' : ' open windows');

        if (!entries.length) {
            var empty = root.document.createElement('p');
            empty.className = 'vellum-mobile-task-empty';
            empty.textContent = 'No open windows';
            list.appendChild(empty);
            return;
        }

        entries.forEach(function (entry) {
            var panelId = entry.getAttribute('data-panel-id') || '';
            var panel = panelForEntry(entry);
            if (!panel) return;
            var row = root.document.createElement('div');
            row.className = 'vellum-mobile-task-row';
            if (panelId === state.activePanelId) row.classList.add('is-current');

            var activate = root.document.createElement('button');
            activate.type = 'button';
            activate.className = 'vellum-mobile-task-activate';
            activate.setAttribute('data-mobile-panel-id', panelId);

            var icon = root.document.createElement('span');
            icon.className = 'vellum-mobile-task-icon';
            var sourceIcon = entry.querySelector('.taskbar-entry-icon');
            if (sourceIcon) icon.appendChild(sourceIcon.cloneNode(true));

            var copy = root.document.createElement('span');
            copy.className = 'vellum-mobile-task-copy';
            var title = root.document.createElement('strong');
            title.textContent = entry.getAttribute('data-taskbar-title') ||
                (entry.querySelector('.taskbar-entry-title') && entry.querySelector('.taskbar-entry-title').textContent) ||
                panelId;
            var status = root.document.createElement('small');
            status.textContent = panelId === state.activePanelId ? 'Current' : (isMinimized(panel) ? 'Minimized' : 'Open');
            copy.appendChild(title);
            copy.appendChild(status);
            activate.appendChild(icon);
            activate.appendChild(copy);

            var close = root.document.createElement('button');
            close.type = 'button';
            close.className = 'vellum-mobile-task-close';
            close.setAttribute('data-mobile-close-panel-id', panelId);
            close.setAttribute('aria-label', 'Close ' + title.textContent);
            close.title = 'Close';
            close.textContent = '\u00d7';

            row.appendChild(activate);
            row.appendChild(close);
            list.appendChild(row);
        });
    }

    function openTasks() {
        closeStartMenu();
        var panel = root.document.getElementById('vellumMobileTasksPanel');
        if (!panel) return;
        if (!panel.hidden) {
            closeTasks();
            return;
        }
        renderTasks();
        panel.hidden = false;
        root.document.body.classList.add('vellum-mobile-tasks-open');
        updateNavigationState();
    }

    function toggleStart(event) {
        if (event) event.stopPropagation();
        closeTasks();
        var desktopButton = root.document.querySelector('.start-button');
        var dropdown = root.document.querySelector('.start-dropdown');
        if (!desktopButton || !dropdown) return;
        desktopButton.click();
        root.setTimeout(function () {
            var open = dropdown.classList.contains('show');
            root.document.body.classList.toggle('vellum-mobile-start-open', open);
            updateNavigationState();
            if (open) {
                var search = dropdown.querySelector('#startMenuSearch');
                if (search && root.document.activeElement === search) search.blur();
                openMobileStartLauncher(dropdown);
            } else {
                resetMobileStartLauncher();
            }
        }, 0);
    }

    function closePanelFromTasks(panelId) {
        var panel = root.document.getElementById(panelId);
        if (!panel) return;
        var closeButton = panel.querySelector('.btn-close, [data-original-id="closeAppHost"]');
        if (closeButton) {
            closeButton.click();
        } else if (typeof root.closePanel === 'function') {
            root.closePanel(panel);
        }
        root.setTimeout(function () {
            if (state.activePanelId === panelId && !entryForPanel(panelId)) {
                state.activePanelId = '';
            }
            renderTasks();
            applyWindowClasses();
        }, 0);
    }

    function resetSubmenuInlineStyles(item) {
        if (!item) return;
        item.querySelectorAll('.menu-submenu').forEach(function (submenu) {
            submenu.style.removeProperty('position');
            submenu.style.removeProperty('left');
            submenu.style.removeProperty('right');
            submenu.style.removeProperty('top');
            submenu.style.removeProperty('bottom');
            submenu.style.removeProperty('width');
            submenu.style.removeProperty('max-height');
            submenu.style.removeProperty('overflow');
            submenu.style.removeProperty('overflow-x');
            submenu.style.removeProperty('overflow-y');
        });
    }

    function normalizeStartLabel(value) {
        return String(value || '').replace(/\s+/g, ' ').trim();
    }

    function getStartOptionLabel(option) {
        if (!option) return '';
        var content = option.querySelector(':scope > .menu-option-content') || option;
        var copy = content.cloneNode(true);
        copy.querySelectorAll('img, .menu-shortcut, .submenu-arrow').forEach(function (node) {
            node.remove();
        });
        return normalizeStartLabel(copy.textContent);
    }

    function getStartOptionIcon(option) {
        if (!option) return null;
        var icon = option.querySelector(':scope > .menu-option-content > .menu-icon, :scope > .menu-icon');
        if (!icon) return null;
        var clone = icon.cloneNode(true);
        clone.removeAttribute('id');
        clone.alt = '';
        clone.setAttribute('aria-hidden', 'true');
        return clone;
    }

    function directStartFolderEntry(item) {
        if (!item || !item.matches || !item.matches('.menu-submenu-item')) return null;
        var option = item.querySelector(':scope > .menu-option.has-submenu');
        var submenu = item.querySelector(':scope > .menu-submenu');
        var label = getStartOptionLabel(option);
        if (!option || !submenu || !label) return null;
        return {
            type: 'folder',
            label: label,
            option: option,
            source: item,
            container: submenu
        };
    }

    function directStartActionEntry(option) {
        if (!option || !option.matches || !option.matches('.menu-option')) return null;
        if (option.classList.contains('has-submenu')) return null;
        var label = getStartOptionLabel(option);
        if (!label) return null;
        var actionable = option.matches('button, a') || !!(
            option.id ||
            option.hasAttribute('onclick') ||
            option.hasAttribute('data-action') ||
            option.hasAttribute('data-app-id') ||
            option.hasAttribute('data-storage-shortcut') ||
            option.hasAttribute('data-web-shortcut')
        );
        return {
            type: 'action',
            label: label,
            option: option,
            source: option,
            disabled: !actionable || option.disabled || option.getAttribute('aria-disabled') === 'true'
        };
    }

    function collectMobileStartEntries(container) {
        if (!container) return [];
        var entries = [];
        Array.prototype.slice.call(container.children).forEach(function (child) {
            if (!child || !child.matches) return;
            if (child.matches(
                '.vellum-mobile-start-header, .vellum-mobile-start-grid, .start-search-container, ' +
                '.start-search-results, .start-menu-user-strip, .menu-separator'
            )) return;

            var folder = directStartFolderEntry(child);
            if (folder) {
                entries.push(folder);
                return;
            }

            var action = directStartActionEntry(child);
            if (action) {
                entries.push(action);
                return;
            }

            Array.prototype.slice.call(child.children || []).forEach(function (nested) {
                var nestedFolder = directStartFolderEntry(nested);
                var nestedAction = directStartActionEntry(nested);
                if (nestedFolder) entries.push(nestedFolder);
                else if (nestedAction) entries.push(nestedAction);
            });
        });
        return entries;
    }

    function updateMobileStartHeader() {
        var title = root.document.getElementById('vellumMobileStartTitle');
        var back = root.document.getElementById('vellumMobileStartFolderBack');
        var search = state.startRoot && state.startRoot.querySelector('#startMenuSearch');
        var searching = !!(search && normalizeStartLabel(search.value));
        if (state.startRoot) state.startRoot.classList.toggle('vellum-mobile-start-searching', searching);
        if (title) title.textContent = searching ? 'Search' : (state.startTitle || 'Start');
        if (back) {
            var available = searching || state.startStack.length > 0;
            back.classList.toggle('is-unavailable', !available);
            back.disabled = !available;
            back.setAttribute('aria-hidden', available ? 'false' : 'true');
        }
    }

    function createMobileStartTile(entry) {
        var tile = root.document.createElement('button');
        tile.type = 'button';
        tile.className = 'vellum-mobile-start-tile';
        tile.title = entry.label;
        tile.setAttribute('aria-label', entry.label);
        if (entry.type === 'folder') {
            tile.classList.add('is-folder');
            tile.setAttribute('aria-haspopup', 'true');
        }
        if (entry.disabled) tile.disabled = true;

        var icon = getStartOptionIcon(entry.option);
        if (icon) tile.appendChild(icon);
        else {
            var fallback = root.document.createElement('span');
            fallback.className = 'vellum-mobile-start-tile-symbol';
            fallback.setAttribute('aria-hidden', 'true');
            fallback.textContent = entry.type === 'folder' ? '\u25a3' : '\u25c7';
            tile.appendChild(fallback);
        }

        var label = root.document.createElement('span');
        label.className = 'vellum-mobile-start-tile-label';
        label.textContent = entry.label;
        tile.appendChild(label);

        if (entry.type === 'folder') {
            var folderMark = root.document.createElement('span');
            folderMark.className = 'vellum-mobile-start-folder-mark';
            folderMark.setAttribute('aria-hidden', 'true');
            folderMark.textContent = '\u203a';
            tile.appendChild(folderMark);
        }

        tile.addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            if (entry.type === 'folder') {
                state.startStack.push({
                    container: state.startCurrent || state.startRoot,
                    title: state.startTitle || 'Start'
                });
                state.startCurrent = entry.container;
                state.startTitle = entry.label;
                renderMobileStartLauncher();
                return;
            }
            if (entry.disabled || !entry.source || typeof entry.source.click !== 'function') return;
            entry.source.click();
            root.setTimeout(closeStartMenu, 0);
        });
        return tile;
    }

    function renderMobileStartLauncher() {
        var grid = root.document.getElementById('vellumMobileStartGrid');
        if (!grid || !state.startRoot) return;
        grid.textContent = '';
        var entries = collectMobileStartEntries(state.startCurrent || state.startRoot);
        entries.forEach(function (entry) {
            grid.appendChild(createMobileStartTile(entry));
        });
        if (!entries.length) {
            var empty = root.document.createElement('p');
            empty.className = 'vellum-mobile-start-empty';
            empty.textContent = 'No items';
            grid.appendChild(empty);
        }
        grid.scrollTop = 0;
        updateMobileStartHeader();
    }

    function openMobileStartLauncher(dropdown) {
        if (!dropdown) return;
        state.startRoot = dropdown;
        state.startCurrent = dropdown;
        state.startTitle = 'Start';
        state.startStack = [];
        dropdown.querySelectorAll('.submenu-open').forEach(function (item) {
            item.classList.remove('submenu-open');
        });
        renderMobileStartLauncher();
    }

    function resetMobileStartLauncher() {
        if (state.startRoot) state.startRoot.classList.remove('vellum-mobile-start-searching');
        state.startCurrent = state.startRoot;
        state.startTitle = 'Start';
        state.startStack = [];
        updateMobileStartHeader();
    }

    function navigateMobileStartBack() {
        if (!state.enabled || !state.startRoot) return false;
        var search = state.startRoot.querySelector('#startMenuSearch');
        if (search && normalizeStartLabel(search.value)) {
            search.value = '';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            updateMobileStartHeader();
            return true;
        }
        if (!state.startStack.length) return false;
        var previous = state.startStack.pop();
        state.startCurrent = previous.container || state.startRoot;
        state.startTitle = previous.title || 'Start';
        renderMobileStartLauncher();
        return true;
    }

    function ensureMobileStartLauncher(dropdown) {
        if (!dropdown || root.document.getElementById('vellumMobileStartGrid')) return;
        var header = root.document.createElement('header');
        header.className = 'vellum-mobile-start-header';
        header.innerHTML =
            '<button type="button" id="vellumMobileStartFolderBack" class="is-unavailable" aria-label="Back" aria-hidden="true">\u2190</button>' +
            '<h2 id="vellumMobileStartTitle">Start</h2>' +
            '<button type="button" id="vellumMobileStartClose" aria-label="Close Start" title="Close">\u00d7</button>';

        var grid = root.document.createElement('div');
        grid.id = 'vellumMobileStartGrid';
        grid.className = 'vellum-mobile-start-grid';
        dropdown.insertBefore(header, dropdown.firstChild);
        dropdown.appendChild(grid);

        header.querySelector('#vellumMobileStartFolderBack').addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            navigateMobileStartBack();
        });
        header.querySelector('#vellumMobileStartClose').addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            closeStartMenu();
            updateNavigationState();
        });

        var search = dropdown.querySelector('#startMenuSearch');
        if (search) {
            search.addEventListener('input', function () {
                root.setTimeout(updateMobileStartHeader, 0);
            });
        }
        state.startRoot = dropdown;
        resetMobileStartLauncher();
    }

    function handleMobileSubmenuClick(event) {
        if (!state.enabled) return;
        var dropdown = root.document.querySelector('.start-dropdown');
        var header = event.target && event.target.closest ? event.target.closest('.menu-option.has-submenu') : null;
        if (!dropdown || !header || !dropdown.contains(header)) return;
        var item = header.parentElement;
        if (!item || !item.classList.contains('menu-submenu-item')) return;

        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();

        var willOpen = !item.classList.contains('submenu-open');
        var parent = item.parentElement;
        if (parent) {
            Array.prototype.slice.call(parent.children).forEach(function (sibling) {
                if (sibling === item || !sibling.classList || !sibling.classList.contains('menu-submenu-item')) return;
                sibling.classList.remove('submenu-open');
                sibling.querySelectorAll('.submenu-open').forEach(function (child) {
                    child.classList.remove('submenu-open');
                });
                resetSubmenuInlineStyles(sibling);
            });
        }
        item.classList.toggle('submenu-open', willOpen);
        if (!willOpen) {
            item.querySelectorAll('.submenu-open').forEach(function (child) {
                child.classList.remove('submenu-open');
            });
        }
        header.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        resetSubmenuInlineStyles(item);
    }

    function createShell() {
        if (root.document.getElementById('vellumMobileNav')) return;

        var nav = root.document.createElement('nav');
        nav.id = 'vellumMobileNav';
        nav.className = 'vellum-mobile-nav';
        nav.setAttribute('aria-label', 'Mobile navigation');
        nav.innerHTML =
            '<button type="button" id="vellumMobileStart" class="vellum-mobile-nav-button" aria-expanded="false">' +
                '<img src="favicon-32x32.png?v=6" alt=""><span>Start</span>' +
            '</button>' +
            '<button type="button" id="vellumMobileBack" class="vellum-mobile-nav-button">' +
                '<span class="vellum-mobile-nav-symbol" aria-hidden="true">\u2190</span><span>Back</span>' +
            '</button>' +
            '<button type="button" id="vellumMobileHome" class="vellum-mobile-nav-button" aria-pressed="true">' +
                '<span class="vellum-mobile-nav-symbol" aria-hidden="true">\u2302</span><span>Home</span>' +
            '</button>' +
            '<button type="button" id="vellumMobileTasks" class="vellum-mobile-nav-button" aria-expanded="false">' +
                '<span class="vellum-mobile-nav-symbol" aria-hidden="true">\u25a3</span><span>Tasks</span>' +
                '<span class="vellum-mobile-nav-count" hidden>0</span>' +
            '</button>';

        var tasks = root.document.createElement('section');
        tasks.id = 'vellumMobileTasksPanel';
        tasks.className = 'vellum-mobile-tasks-panel';
        tasks.setAttribute('role', 'dialog');
        tasks.setAttribute('aria-modal', 'true');
        tasks.setAttribute('aria-labelledby', 'vellumMobileTasksTitle');
        tasks.hidden = true;
        tasks.innerHTML =
            '<header class="vellum-mobile-tasks-header">' +
                '<div><h2 id="vellumMobileTasksTitle">Tasks</h2><span id="vellumMobileTaskCount" aria-live="polite"></span></div>' +
                '<button type="button" id="vellumMobileTasksClose" aria-label="Close tasks" title="Close">\u00d7</button>' +
            '</header>' +
            '<div id="vellumMobileTaskList" class="vellum-mobile-task-list"></div>';

        root.document.body.appendChild(tasks);
        root.document.body.appendChild(nav);

        root.document.getElementById('vellumMobileStart').addEventListener('click', toggleStart);
        root.document.getElementById('vellumMobileBack').addEventListener('click', goBack);
        root.document.getElementById('vellumMobileHome').addEventListener('click', function () { showHome(); });
        root.document.getElementById('vellumMobileTasks').addEventListener('click', openTasks);
        root.document.getElementById('vellumMobileTasksClose').addEventListener('click', closeTasks);
        tasks.addEventListener('click', function (event) {
            var activate = event.target.closest('[data-mobile-panel-id]');
            if (activate) {
                restoreAndFocusPanel(activate.getAttribute('data-mobile-panel-id'));
                return;
            }
            var close = event.target.closest('[data-mobile-close-panel-id]');
            if (close) closePanelFromTasks(close.getAttribute('data-mobile-close-panel-id'));
        });

        var dropdown = root.document.querySelector('.start-dropdown');
        if (dropdown) {
            ensureMobileStartLauncher(dropdown);
            dropdown.addEventListener('click', handleMobileSubmenuClick, true);
            state.startObserver = new MutationObserver(function () {
                var open = dropdown.classList.contains('show');
                root.document.body.classList.toggle('vellum-mobile-start-open', state.enabled && open);
                updateNavigationState();
            });
            state.startObserver.observe(dropdown, { attributes: true, attributeFilter: ['class'] });
        }
    }

    function updateVisualViewport() {
        var viewport = root.visualViewport;
        var layoutHeight = Math.max(1, Number(root.innerHeight) || 1);
        var layoutWidth = Math.max(1, Number(root.innerWidth) || 1);
        var height = Math.max(1, Math.min(viewport ? viewport.height : layoutHeight, layoutHeight));
        var width = Math.max(1, Math.min(viewport ? viewport.width : layoutWidth, layoutWidth));
        var offsetTop = Math.max(0, Math.min(viewport ? viewport.offsetTop : 0, layoutHeight - height));
        var doc = root.document.documentElement;
        doc.style.setProperty('--vellum-mobile-visual-height', Math.round(height) + 'px');
        doc.style.setProperty('--vellum-mobile-visual-offset-top', Math.round(offsetTop) + 'px');

        var layoutChanged = !!state.layoutHeight && (
            Math.abs(layoutHeight - state.layoutHeight) > 80 ||
            Math.abs(layoutWidth - state.layoutWidth) > 80
        );
        if (layoutChanged || Math.abs(width - state.viewportWidth) > 80) {
            state.viewportBaseline = height;
            state.viewportWidth = width;
        } else {
            state.viewportBaseline = Math.max(state.viewportBaseline || 0, height);
        }
        state.layoutHeight = layoutHeight;
        state.layoutWidth = layoutWidth;
        var keyboardOpen = state.enabled && !layoutChanged && state.viewportBaseline - height > 120;
        root.document.body.classList.toggle('vellum-mobile-keyboard-open', keyboardOpen);
        postViewportToActiveApp();
    }

    function scheduleTaskSync() {
        // The taskbar observer is installed on every client. Desktop mutations do
        // not require mobile bookkeeping and must not feed another mutation back
        // into the same observer.
        if (!state.enabled) return;
        if (state.syncTimer) return;
        state.syncTimer = root.setTimeout(function () {
            state.syncTimer = 0;
            markManagedPanels();
            if (state.activePanelId && !entryForPanel(state.activePanelId)) {
                state.activePanelId = frontmostPanelId();
            }
            applyWindowClasses();
            if (!root.document.getElementById('vellumMobileTasksPanel').hidden) renderTasks();
        }, 0);
    }

    function enable() {
        if (!state.initialized) return;
        state.enabled = true;
        root.document.body.classList.add(MOBILE_CLASS);
        updateVisualViewport();
        markManagedPanels();
        if (!state.activePanelId) state.activePanelId = frontmostPanelId();
        applyWindowClasses();
    }

    function disable() {
        state.enabled = false;
        state.activePanelId = '';
        state.history = [];
        root.document.body.classList.remove(
            MOBILE_CLASS,
            'vellum-mobile-home',
            'vellum-mobile-keyboard-open',
            'vellum-mobile-start-open',
            'vellum-mobile-tasks-open'
        );
        closeTasks();
        closeStartMenu();
        root.document.querySelectorAll('[' + MANAGED_ATTRIBUTE + '="true"]').forEach(function (panel) {
            panel.removeAttribute(MANAGED_ATTRIBUTE);
            panel.classList.remove(ACTIVE_CLASS, HIDDEN_CLASS);
        });
        taskbarEntries().forEach(function (entry) {
            entry.classList.remove('vellum-mobile-current-task');
        });
        updateNavigationState();
    }

    function reevaluateMode() {
        var next = shouldUseMobileMode();
        if (next && !state.enabled) enable();
        if (!next && state.enabled) disable();
        updateVisualViewport();
        return state.enabled;
    }

    function initialize() {
        if (state.initialized || !root.document.body) return;
        state.initialized = true;
        createShell();

        var taskbar = root.document.getElementById('taskbar');
        if (taskbar) {
            state.taskObserver = new MutationObserver(scheduleTaskSync);
            state.taskObserver.observe(taskbar, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'data-taskbar-title', 'title']
            });
        }
        root.document.addEventListener('click', handleMobileMinimizeCapture, true);

        root.addEventListener('vellumWindowFocused', function (event) {
            if (!state.enabled) return;
            var panelId = event && event.detail && event.detail.panelId;
            if (!panelId) return;
            state.pendingFocusPanelId = panelId;
            root.setTimeout(function () {
                if (!state.enabled || state.pendingFocusPanelId !== panelId) return;
                state.pendingFocusPanelId = '';
                var panel = root.document.getElementById(panelId);
                if (panel && entryForPanel(panelId) && !isMinimized(panel)) {
                    setActivePanel(panelId);
                }
            }, 0);
        });
        root.addEventListener('resize', reevaluateMode);
        root.addEventListener('orientationchange', function () {
            state.viewportBaseline = 0;
            root.setTimeout(reevaluateMode, 50);
        });
        if (root.visualViewport) {
            root.visualViewport.addEventListener('resize', updateVisualViewport);
            root.visualViewport.addEventListener('scroll', updateVisualViewport);
        }

        reevaluateMode();
        root.setTimeout(function () {
            if (!state.enabled) return;
            if (!state.activePanelId) state.activePanelId = frontmostPanelId();
            applyWindowClasses();
        }, 250);
    }

    root.VellumMobileShell = Object.freeze({
        initialize: initialize,
        isEnabled: function () { return state.enabled || shouldUseMobileMode(); },
        getActivePanelId: function () { return state.activePanelId; },
        activatePanel: restoreAndFocusPanel,
        showHome: showHome,
        showTasks: openTasks,
        reevaluate: reevaluateMode,
        sync: scheduleTaskSync
    });

    if (root.document.readyState === 'loading') {
        root.document.addEventListener('DOMContentLoaded', initialize, { once: true });
    } else {
        initialize();
    }
})(window);
