// activity-log.js — System-wide event logging
// Types: app-install, app-uninstall, permission-grant, vfs-write, vfs-delete,
//        notification-send, workspace-switch, file-op, system

(function () {
    'use strict';

    var STORAGE_KEY = 'coc_activity_log';
    var MAX_ENTRIES = 500;
    var _nextId = 1;
    var _log = [];

    function load() {
        try {
            var raw = appStorage.getItem(STORAGE_KEY);
            if (raw) {
                _log = JSON.parse(raw);
                if (!Array.isArray(_log)) _log = [];
                for (var i = 0; i < _log.length; i++) {
                    if (_log[i].id >= _nextId) _nextId = _log[i].id + 1;
                }
            }
        } catch (e) {
            _log = [];
        }
    }

    function save() {
        try {
            appStorage.setItem(STORAGE_KEY, JSON.stringify(_log));
        } catch (e) { /* quota */ }
    }

    function logActivity(type, detail, meta) {
        var entry = {
            id: _nextId++,
            time: Date.now(),
            type: type || 'system',
            detail: detail || '',
            meta: meta || null
        };
        _log.push(entry);
        if (_log.length > MAX_ENTRIES) {
            _log = _log.slice(_log.length - MAX_ENTRIES);
        }
        save();
        var panel = document.getElementById('activityLogPanel');
        if (_panelOpen || (panel && panel.classList && panel.classList.contains('open'))) {
            _panelOpen = true;
            renderLogList();
        }
        return entry;
    }

    function getActivityLog(filter) {
        if (!filter) return _log.slice();
        return _log.filter(function (e) {
            if (filter.type && e.type !== filter.type) return false;
            if (filter.search) {
                var q = filter.search.toLowerCase();
                if (e.detail.toLowerCase().indexOf(q) === -1 &&
                    e.type.toLowerCase().indexOf(q) === -1) return false;
            }
            if (filter.since && e.time < filter.since) return false;
            return true;
        });
    }

    function clearActivityLog() {
        _log = [];
        _nextId = 1;
        save();
        if (_panelOpen) renderLogList();
    }

    function exportActivityLog() {
        var filename = 'activity-log-' + new Date().toISOString().slice(0, 10) + '.json';
        var blob = new Blob([JSON.stringify(_log, null, 2)], { type: 'application/json' });
        if (typeof window.saveFileLocally === 'function') {
            window.saveFileLocally(filename, blob);
        } else {
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }
    }

    // --- Panel rendering ---

    var _panelOpen = false;
    var _filterType = '';
    var _filterSearch = '';

    function renderLogList() {
        var listEl = document.getElementById('alLogList');
        if (!listEl) return;

        var filtered = getActivityLog({
            type: _filterType || undefined,
            search: _filterSearch || undefined
        });

        if (filtered.length === 0) {
            listEl.innerHTML = '<div class="am-empty">No activity logged.</div>';
            return;
        }

        var html = '';
        for (var i = filtered.length - 1; i >= 0; i--) {
            var e = filtered[i];
            var d = new Date(e.time);
            var ts = d.toLocaleDateString() + ' ' + d.toLocaleTimeString();
            var icon = getTypeIcon(e.type);
            html += '<div class="al-entry">' +
                '<span class="al-icon">' + icon + '</span>' +
                '<span class="al-detail">' + escapeHtml(e.detail) + '</span>' +
                '<span class="al-type">' + escapeHtml(e.type) + '</span>' +
                '<span class="al-time">' + ts + '</span>' +
                '</div>';
        }
        listEl.innerHTML = html;
    }

    function getTypeIcon(type) {
        switch (type) {
            case 'app-install': return '&#128230;';
            case 'app-uninstall': return '&#128465;';
            case 'permission-grant': return '&#128274;';
            case 'vfs-write': return '&#128190;';
            case 'vfs-delete': return '&#128465;';
            case 'notification-send': return '&#128276;';
            case 'workspace-switch': return '&#128187;';
            case 'file-op': return '&#128196;';
            case 'system': return '&#9881;';
            default: return '&#9679;';
        }
    }

    function escapeHtml(s) {
        if (!s) return '';
        return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // --- Panel toggle ---

    function toggleActivityLogPanel() {
        var panel = document.getElementById('activityLogPanel');
        if (!panel) return;
        var isOpen = panel.classList.contains('open');
        if (!isOpen) {
            panel.classList.add('open');
            panel.classList.remove('minimized');
            if (panel._minimizeState) panel._minimizeState.isMinimized = false;
            panel.style.removeProperty('display');
            if (!panel.style.left || panel.style.left === '') {
                panel.style.left = '200px';
                panel.style.top = '80px';
            }
            _panelOpen = true;
            renderLogList();
            if (window.bringToFront) window.bringToFront(panel);
            if (window.updateTaskbarEntry) window.updateTaskbarEntry('activityLogPanel', false);
        } else {
            _panelOpen = false;
            if (window.closePanel) window.closePanel(panel);
        }
    }

    // --- Init ---

    function init() {
        load();

        var filterInput = document.getElementById('alFilterInput');
        if (filterInput) {
            filterInput.addEventListener('input', function () {
                _filterSearch = this.value;
                renderLogList();
            });
        }

        var typeSelect = document.getElementById('alTypeFilter');
        if (typeSelect) {
            typeSelect.addEventListener('change', function () {
                _filterType = this.value;
                renderLogList();
            });
        }

        var exportBtn = document.getElementById('alExportBtn');
        if (exportBtn) exportBtn.addEventListener('click', exportActivityLog);

        var clearBtn = document.getElementById('alClearBtn');
        if (clearBtn) clearBtn.addEventListener('click', function () {
            if (confirm('Clear all activity log entries?')) clearActivityLog();
        });

        var closeBtn = document.getElementById('closeActivityLog');
        if (closeBtn) closeBtn.addEventListener('click', function () {
            var panel = document.getElementById('activityLogPanel');
            if (panel) { _panelOpen = false; if (window.closePanel) window.closePanel(panel); }
        });

        var toggleBtn = document.getElementById('toggleActivityLog');
        if (toggleBtn) toggleBtn.addEventListener('click', toggleActivityLogPanel);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.activityLog = {
        log: logActivity,
        get: getActivityLog,
        clear: clearActivityLog,
        export: exportActivityLog,
        toggle: toggleActivityLogPanel
    };
})();
