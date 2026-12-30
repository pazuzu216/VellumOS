(function () {
    'use strict';

    if (typeof window.applyTaskbarSettingsOnLoad === 'function') return;

    var STORAGE_KEY = 'coc_taskbar_settings';
    var DEFAULT_SETTINGS = {
        autoHide: false,
        position: 'top',
        size: 'medium',
        contentMode: 'both',
        widthMode: 'normal',
        navMode: 'auto',
        iconSize: 'medium'
    };

    function cloneDefaults() {
        return {
            autoHide: DEFAULT_SETTINGS.autoHide,
            position: DEFAULT_SETTINGS.position,
            size: DEFAULT_SETTINGS.size,
            contentMode: DEFAULT_SETTINGS.contentMode,
            widthMode: DEFAULT_SETTINGS.widthMode,
            navMode: DEFAULT_SETTINGS.navMode,
            iconSize: DEFAULT_SETTINGS.iconSize
        };
    }

    function normalizeSettings(rawSettings) {
        var source = (rawSettings && typeof rawSettings === 'object') ? rawSettings : {};
        var normalized = {
            autoHide: source.autoHide === true,
            position: ['bottom', 'left', 'right'].includes(source.position) ? source.position : 'top',
            size: String(source.size || '').toLowerCase(),
            contentMode: String(source.contentMode || '').toLowerCase(),
            widthMode: String(source.widthMode || '').toLowerCase(),
            navMode: String(source.navMode || '').toLowerCase(),
            iconSize: String(source.iconSize || '').toLowerCase()
        };

        if (normalized.size !== 'small' && normalized.size !== 'large') {
            normalized.size = 'medium';
        }
        if (normalized.contentMode !== 'icon' && normalized.contentMode !== 'text') {
            normalized.contentMode = 'both';
        }
        if (normalized.widthMode !== 'compact' && normalized.widthMode !== 'wide') {
            normalized.widthMode = 'normal';
        }
        if (normalized.navMode !== 'always' && normalized.navMode !== 'never') {
            normalized.navMode = 'auto';
        }
        if (normalized.iconSize !== 'tiny' && normalized.iconSize !== 'small' && normalized.iconSize !== 'large') {
            normalized.iconSize = 'medium';
        }
        return normalized;
    }

    function readStoredSettings() {
        var raw = '';
        try {
            raw = appStorage.getItem(STORAGE_KEY) || '';
            if (!raw) return cloneDefaults();
            return normalizeSettings(JSON.parse(raw));
        } catch (e) {
            var plain = String(raw || '').trim().toLowerCase();
            if (plain === 'small' || plain === 'medium' || plain === 'large') {
                return normalizeSettings({ size: plain });
            }
            return cloneDefaults();
        }
    }

    function writeStoredSettings(settings) {
        try {
            appStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
        } catch (e) {
            // ignore
        }
    }

    function removeStoredSettings() {
        try {
            appStorage.removeItem(STORAGE_KEY);
        } catch (e) {
            // ignore
        }
    }

    function setBodyClassByPrefix(prefix, suffix) {
        var body = document.body;
        if (!body) return;
        var classes = String(body.className || '').split(/\s+/);
        var kept = [];
        for (var i = 0; i < classes.length; i += 1) {
            var name = classes[i];
            if (!name) continue;
            if (name.indexOf(prefix) === 0) continue;
            kept.push(name);
        }
        if (suffix) kept.push(prefix + suffix);
        body.className = kept.join(' ');
    }


    function getUiSettings() {
        var sizeEl = document.getElementById('taskbarSizeSelect');
        var contentEl = document.getElementById('taskbarContentSelect');
        var widthEl = document.getElementById('taskbarWidthSelect');
        var navEl = document.getElementById('taskbarNavModeSelect');
        var iconSizeEl = document.getElementById('taskbarIconSizeSelect');
        return normalizeSettings({
            autoHide: !!document.getElementById('taskbarAutoHide')?.checked,
            position: document.getElementById('taskbarPosition')?.value,
            size: sizeEl ? sizeEl.value : DEFAULT_SETTINGS.size,
            contentMode: contentEl ? contentEl.value : DEFAULT_SETTINGS.contentMode,
            widthMode: widthEl ? widthEl.value : DEFAULT_SETTINGS.widthMode,
            navMode: navEl ? navEl.value : DEFAULT_SETTINGS.navMode,
            iconSize: iconSizeEl ? iconSizeEl.value : DEFAULT_SETTINGS.iconSize
        });
    }

    function setUiSettings(settingsInput) {
        var settings = normalizeSettings(settingsInput);
        var autoHide = document.getElementById('taskbarAutoHide');
        var position = document.getElementById('taskbarPosition');
        if (position) position.value = settings.position;
        if (autoHide) autoHide.checked = settings.autoHide;
        var sizeEl = document.getElementById('taskbarSizeSelect');
        var contentEl = document.getElementById('taskbarContentSelect');
        var widthEl = document.getElementById('taskbarWidthSelect');
        var navEl = document.getElementById('taskbarNavModeSelect');
        var iconSizeEl = document.getElementById('taskbarIconSizeSelect');
        if (sizeEl) sizeEl.value = settings.size;
        if (contentEl) contentEl.value = settings.contentMode;
        if (widthEl) widthEl.value = settings.widthMode;
        if (navEl) navEl.value = settings.navMode;
        if (iconSizeEl) iconSizeEl.value = settings.iconSize;
    }

    function getTaskbarIconSizePx(settingsInput) {
        var settings = normalizeSettings(settingsInput);
        if (settings.iconSize === 'tiny') return 10;
        if (settings.iconSize === 'small') return 12;
        if (settings.iconSize === 'large') return 40;
        return 16;
    }

    function getIconOnlyButtonSize(settingsInput) {
        var settings = normalizeSettings(settingsInput);
        var iconPx = getTaskbarIconSizePx(settings);
        if (settings.size === 'small') return Math.max(18, iconPx + 6);
        if (settings.size === 'large') return Math.max(30, iconPx + 12);
        return Math.max(24, iconPx + 8);
    }

    function applyPreview(settingsInput) {
        var settings = normalizeSettings(settingsInput);
        var preview = document.getElementById('taskbarSettingsPreview');
        if (!preview) return;
        var entry = preview.querySelector('.taskbar-settings-preview-entry');
        var icon = preview.querySelector('.taskbar-settings-preview-icon');
        var title = preview.querySelector('.taskbar-settings-preview-title');
        if (!entry || !icon || !title) return;

        entry.style.minWidth = '';
        entry.style.maxWidth = '';
        entry.style.width = '';
        entry.style.height = '';
        entry.style.justifyContent = '';
        entry.style.fontSize = '';
        entry.style.padding = '';
        icon.style.display = '';
        title.style.display = '';
        var previewIconImg = preview.querySelector('.taskbar-settings-preview-icon .taskbar-icon');
        if (previewIconImg) {
            previewIconImg.style.width = '';
            previewIconImg.style.height = '';
        }

        if (settings.size === 'small') {
            entry.style.fontSize = '9px';
            entry.style.padding = '1px 3px';
        } else if (settings.size === 'large') {
            entry.style.fontSize = '13px';
            entry.style.padding = '6px 10px';
        }
        if (previewIconImg) {
            var previewIconPx = getTaskbarIconSizePx(settings);
            previewIconImg.style.width = previewIconPx + 'px';
            previewIconImg.style.height = previewIconPx + 'px';
        }

        if (settings.widthMode === 'compact') {
            entry.style.maxWidth = '132px';
        } else if (settings.widthMode === 'wide') {
            entry.style.maxWidth = '240px';
        } else {
            entry.style.maxWidth = '180px';
        }

        if (settings.contentMode === 'icon') {
            title.style.display = 'none';
            var iconOnlySize = getIconOnlyButtonSize(settings);
            entry.style.justifyContent = 'center';
            entry.style.minWidth = iconOnlySize + 'px';
            entry.style.maxWidth = iconOnlySize + 'px';
            entry.style.width = iconOnlySize + 'px';
            entry.style.height = iconOnlySize + 'px';
            entry.style.padding = '0';
        } else if (settings.contentMode === 'text') {
            icon.style.display = 'none';
        }
    }

    function applyContainer(settingsInput) {
        var settings = normalizeSettings(settingsInput);
        var root = document.documentElement;
        var body = document.body;
        if (!root || !body) return;

        function setVar(name, value) {
            root.style.setProperty(name, value, 'important');
        }

        if (settings.size === 'small') {
            setVar('--taskbar-height', '22px');
            setVar('--taskbar-entry-font-size', '9px');
            setVar('--taskbar-entry-padding-y', '1px');
            setVar('--taskbar-entry-padding-x', '3px');
            setVar('--taskbar-nav-btn-font-size', '6px');
            setVar('--taskbar-nav-indicator-font-size', '7px');
        } else if (settings.size === 'large') {
            setVar('--taskbar-height', '40px');
            setVar('--taskbar-entry-font-size', '13px');
            setVar('--taskbar-entry-padding-y', '6px');
            setVar('--taskbar-entry-padding-x', '8px');
            setVar('--taskbar-nav-btn-font-size', '9px');
            setVar('--taskbar-nav-indicator-font-size', '10px');
        } else {
            setVar('--taskbar-height', '32px');
            setVar('--taskbar-entry-font-size', '12px');
            setVar('--taskbar-entry-padding-y', '4px');
            setVar('--taskbar-entry-padding-x', '6px');
            setVar('--taskbar-nav-btn-font-size', '8px');
            setVar('--taskbar-nav-indicator-font-size', '9px');
        }

        var iconPx = getTaskbarIconSizePx(settings);
        setVar('--taskbar-entry-icon-size', iconPx + 'px');
        setVar('--start-button-icon-size', iconPx + 'px');
        setVar('--start-button-icon-only-size', getIconOnlyButtonSize(settings) + 'px');

        if (settings.widthMode === 'compact') {
            setVar('--taskbar-entry-min-width', '64px');
            setVar('--taskbar-entry-max-width', '130px');
        } else if (settings.widthMode === 'wide') {
            setVar('--taskbar-entry-min-width', '110px');
            setVar('--taskbar-entry-max-width', '240px');
        } else {
            setVar('--taskbar-entry-min-width', '80px');
            setVar('--taskbar-entry-max-width', '180px');
        }

        setBodyClassByPrefix('taskbar-content-', settings.contentMode);
        setBodyClassByPrefix('taskbar-nav-', settings.navMode === 'never' ? 'never' : '');
        body.dataset.taskbarNavMode = settings.navMode;
        body.classList.toggle('taskbar-auto-hide', settings.autoHide);
        body.dataset.taskbarPosition = settings.position;

        var taskbar = document.getElementById('taskbar');
        var wrapper = document.getElementById('taskbarWrapper');
        var navUp = document.getElementById('taskbarNavUp');
        var navDown = document.getElementById('taskbarNavDown');
        var navIndicator = document.getElementById('taskbarNavIndicator');

        if (settings.size === 'small') {
            if (taskbar) taskbar.style.minHeight = '22px';
            if (wrapper) wrapper.style.minHeight = '26px';
            if (navUp) navUp.style.fontSize = '6px';
            if (navDown) navDown.style.fontSize = '6px';
            if (navIndicator) navIndicator.style.fontSize = '7px';
        } else if (settings.size === 'large') {
            if (taskbar) taskbar.style.minHeight = '40px';
            if (wrapper) wrapper.style.minHeight = '44px';
            if (navUp) navUp.style.fontSize = '9px';
            if (navDown) navDown.style.fontSize = '9px';
            if (navIndicator) navIndicator.style.fontSize = '10px';
        } else {
            if (taskbar) taskbar.style.minHeight = '32px';
            if (wrapper) wrapper.style.minHeight = '36px';
            if (navUp) navUp.style.fontSize = '8px';
            if (navDown) navDown.style.fontSize = '8px';
            if (navIndicator) navIndicator.style.fontSize = '9px';
        }

        if (taskbar) {
            if (settings.navMode === 'never') {
                taskbar.style.overflowX = 'auto';
                taskbar.style.overflowY = 'hidden';
            } else {
                taskbar.style.overflowX = 'hidden';
                taskbar.style.overflowY = 'hidden';
            }
        }
    }

    function applyEntries(settingsInput) {
        var settings = normalizeSettings(settingsInput);
        var entries = document.querySelectorAll('#taskbar .taskbar-entry');
        for (var i = 0; i < entries.length; i += 1) {
            var entry = entries[i];
            var icon = entry.querySelector('.taskbar-entry-icon');
            var title = entry.querySelector('.taskbar-entry-title');

            entry.style.minWidth = '';
            entry.style.maxWidth = '';
            entry.style.width = '';
            entry.style.height = '';
            entry.style.fontSize = '';
            entry.style.padding = '';
            entry.style.justifyContent = '';
            if (icon) icon.style.display = '';
            if (title) title.style.display = '';

            if (settings.widthMode === 'compact') {
                entry.style.minWidth = '64px';
                entry.style.maxWidth = '130px';
            } else if (settings.widthMode === 'wide') {
                entry.style.minWidth = '110px';
                entry.style.maxWidth = '240px';
            } else {
                entry.style.minWidth = '80px';
                entry.style.maxWidth = '180px';
            }

            if (settings.size === 'small') {
                entry.style.fontSize = '9px';
                entry.style.padding = '1px 3px';
            } else if (settings.size === 'large') {
                entry.style.fontSize = '13px';
                entry.style.padding = '6px 8px';
            } else {
                entry.style.fontSize = '12px';
                entry.style.padding = '4px 6px';
            }

            var iconPx = getTaskbarIconSizePx(settings);
            var iconImg = entry.querySelector('.taskbar-icon');
            if (iconImg) {
                iconImg.style.width = iconPx + 'px';
                iconImg.style.height = iconPx + 'px';
            }

            if (settings.contentMode === 'icon') {
                var iconOnlySize = getIconOnlyButtonSize(settings);
                entry.style.justifyContent = 'center';
                entry.style.minWidth = iconOnlySize + 'px';
                entry.style.maxWidth = iconOnlySize + 'px';
                entry.style.width = iconOnlySize + 'px';
                entry.style.height = iconOnlySize + 'px';
                entry.style.padding = '0';
                if (title) title.style.display = 'none';
            } else if (settings.contentMode === 'text') {
                if (icon) icon.style.display = 'none';
            }
        }
    }

    function refreshRows() {
        if (typeof window.updateTaskbarRows !== 'function') return;
        setTimeout(function () {
            try {
                window.updateTaskbarRows();
            } catch (e) {
                // ignore
            }
        }, 20);
    }

    function applySettings(settingsInput, options) {
        var settings = normalizeSettings(settingsInput);
        var opts = options || {};
        applyContainer(settings);
        applyEntries(settings);
        applyPreview(settings);
        if (opts.save === true) {
            writeStoredSettings(settings);
        }
        refreshRows();
        return settings;
    }

    function runLivePreview() {
        var settings = getUiSettings();
        applySettings(settings, { save: false });
    }

    function runApply() {
        var settings = getUiSettings();
        applySettings(settings, { save: true });
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Taskbar settings applied.', '#4CAF50', 'white', 2200);
        }
    }

    function runReset() {
        removeStoredSettings();
        setUiSettings(DEFAULT_SETTINGS);
        applySettings(DEFAULT_SETTINGS, { save: false });
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Taskbar settings reset.', '#4CAF50', 'white', 2200);
        }
    }

    function openPanelFallback() {
        var panel = document.getElementById('taskbarSettingsPanel');
        if (!panel) return;
        setUiSettings(readStoredSettings());
        panel.classList.add('open');
        panel.classList.remove('minimized');
        panel.style.removeProperty('display');
        panel.style.display = '';
        if (typeof window.bringToFront === 'function') {
            window.bringToFront(panel);
        }
    }

    function bindHandlers() {
        var controlIds = ['taskbarPosition', 'taskbarAutoHide', 'taskbarSizeSelect', 'taskbarContentSelect', 'taskbarWidthSelect', 'taskbarNavModeSelect', 'taskbarIconSizeSelect'];
        for (var i = 0; i < controlIds.length; i += 1) {
            var control = document.getElementById(controlIds[i]);
            if (!control || control.dataset.taskbarFallbackBound === 'true') continue;
            control.dataset.taskbarFallbackBound = 'true';
            control.addEventListener('change', runLivePreview);
        }

        var applyBtn = document.getElementById('applyTaskbarSettings');
        if (applyBtn && applyBtn.dataset.taskbarFallbackBound !== 'true') {
            applyBtn.dataset.taskbarFallbackBound = 'true';
            applyBtn.addEventListener('click', function () {
                runApply();
            });
        }

        var resetBtn = document.getElementById('resetTaskbarSettings');
        if (resetBtn && resetBtn.dataset.taskbarFallbackBound !== 'true') {
            resetBtn.dataset.taskbarFallbackBound = 'true';
            resetBtn.addEventListener('click', function () {
                runReset();
            });
        }
    }

    function initializeFallback() {
        var settings = readStoredSettings();
        setUiSettings(settings);
        applySettings(settings, { save: false });
        bindHandlers();
    }

    window.runTaskbarSettingsLivePreview = runLivePreview;
    window.runTaskbarSettingsApply = runApply;
    window.runTaskbarSettingsReset = runReset;
    if (typeof window.openTaskbarSettingsPanel !== 'function') {
        window.openTaskbarSettingsPanel = openPanelFallback;
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initializeFallback);
    } else {
        setTimeout(initializeFallback, 0);
    }
})();
