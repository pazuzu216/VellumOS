// spotlight-search.js - Fuzzy search overlay for apps, panels, settings, and files
// Triggered by Ctrl+Space via keyboard shortcuts manager

(function () {
    'use strict';

    var _index = [];
    var _selectedIdx = -1;
    var _results = [];
    var _visible = false;

    var RECENT_USAGE_KEY = 'coc_spotlight_recent_targets_v1';
    var RECENT_USAGE_MAX = 180;
    var RECENT_USAGE_TTL_MS = 1000 * 60 * 60 * 24 * 45;
    var _recentUsage = loadRecentUsage();

    function getStorage() {
        if (typeof appStorage !== 'undefined' && appStorage) return appStorage;
        if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
        return null;
    }

    function loadRecentUsage() {
        var storage = getStorage();
        if (!storage) return {};
        try {
            var raw = storage.getItem(RECENT_USAGE_KEY);
            if (!raw) return {};
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return {};
            return pruneRecentUsage(parsed, false);
        } catch (_err) {
            return {};
        }
    }

    function saveRecentUsage() {
        var storage = getStorage();
        if (!storage) return;
        try {
            var normalized = pruneRecentUsage(_recentUsage, true);
            storage.setItem(RECENT_USAGE_KEY, JSON.stringify(normalized));
        } catch (_err) {
            // Ignore quota/storage failures.
        }
    }

    function pruneRecentUsage(map, mutateSource) {
        var now = Date.now();
        var entries = [];
        var key;
        for (key in map) {
            if (!Object.prototype.hasOwnProperty.call(map, key)) continue;
            var ts = Number(map[key]);
            if (!Number.isFinite(ts) || ts <= 0) continue;
            if ((now - ts) > RECENT_USAGE_TTL_MS) continue;
            entries.push({ key: key, ts: ts });
        }

        entries.sort(function (a, b) { return b.ts - a.ts; });
        if (entries.length > RECENT_USAGE_MAX) entries.length = RECENT_USAGE_MAX;

        var normalized = {};
        for (var i = 0; i < entries.length; i += 1) {
            normalized[entries[i].key] = entries[i].ts;
        }

        if (mutateSource) {
            _recentUsage = normalized;
        }

        return normalized;
    }

    function getItemRecentKey(item) {
        if (!item) return '';
        if (item.recentKey) return String(item.recentKey);
        return String(item.type || 'item') + ':' + String(item.detail || item.name || '');
    }

    function getRecentUsageBoost(item) {
        var key = getItemRecentKey(item);
        if (!key || !_recentUsage[key]) return 0;

        var ageMs = Date.now() - Number(_recentUsage[key]);
        if (!Number.isFinite(ageMs) || ageMs < 0) return 0;

        // Strong boost for very recent usage, then decay gradually.
        var ageHours = ageMs / (1000 * 60 * 60);
        var boost = 130 - (ageHours * 3.5);
        return boost > 0 ? boost : 0;
    }

    function rememberRecentUsage(item) {
        var key = getItemRecentKey(item);
        if (!key) return;
        _recentUsage[key] = Date.now();
        saveRecentUsage();
    }

    function getTaskbarWindowEntries() {
        var taskbar = document.getElementById('taskbar');
        if (!taskbar) return [];

        var entries = Array.from(taskbar.querySelectorAll('.taskbar-entry[data-panel-id]'));
        var out = [];
        var total = entries.length;

        for (var i = 0; i < total; i += 1) {
            var entry = entries[i];
            var panelId = (entry.getAttribute('data-panel-id') || '').trim();
            if (!panelId) continue;

            var titleEl = entry.querySelector('.taskbar-entry-title');
            var title = (titleEl ? titleEl.textContent : entry.getAttribute('data-taskbar-title')) || panelId;
            title = String(title || '').trim() || panelId;

            var iconImg = entry.querySelector('.taskbar-icon');
            var iconSrc = iconImg ? (iconImg.getAttribute('src') || '') : '';
            var isActive = entry.classList.contains('active');

            var item = {
                type: 'Window',
                name: title,
                detail: panelId,
                icon: iconSrc,
                recentKey: 'window:' + panelId,
                recentScore: ((total - i) * 8) + (isActive ? 48 : 0),
                keywords: [panelId, title],
                action: (function (taskbarEntry) {
                    return function () {
                        window.activateTaskbarWindow(taskbarEntry);
                    };
                })(entry)
            };
            item.recentScore += getRecentUsageBoost(item);
            out.push(item);
        }

        return out;
    }

    function getInstalledAppEntries(windowEntries) {
        if (!window.getInstalledApps) return [];
        var apps = (window.getVisibleInstalledApps ? window.getVisibleInstalledApps() : window.getInstalledApps()) || [];
        var out = [];

        var openNames = new Set();
        for (var wi = 0; wi < windowEntries.length; wi += 1) {
            openNames.add(String(windowEntries[wi].name || '').toLowerCase());
        }

        for (var i = 0; i < apps.length; i += 1) {
            var app = apps[i];
            if (!app || !app.id) continue;

            var item = {
                type: 'App',
                name: app.name || app.id,
                detail: app.description || app.id,
                icon: app.icon || '',
                recentKey: 'app:' + app.id,
                recentScore: 0,
                keywords: [app.id, app.name || '', app.description || ''],
                action: (function (targetAppId) {
                    return function () {
                        if (window.launchInstalledApp) window.launchInstalledApp(targetAppId);
                    };
                })(app.id)
            };

            if (openNames.has(String(item.name || '').toLowerCase())) {
                item.recentScore += 24;
            }
            item.recentScore += getRecentUsageBoost(item);
            out.push(item);
        }

        return out;
    }

    function getPanelEntries() {
        if (!window.PANEL_TASKBAR_INFO) return [];
        var info = window.PANEL_TASKBAR_INFO;
        var out = [];

        for (var panelId in info) {
            if (!Object.prototype.hasOwnProperty.call(info, panelId)) continue;
            var entry = info[panelId] || {};
            var item = {
                type: 'Panel',
                name: entry.title || panelId,
                detail: panelId,
                icon: '',
                recentKey: 'panel:' + panelId,
                recentScore: 0,
                keywords: [panelId, entry.title || ''],
                action: (function (targetPanelId) {
                    return function () {
                        if (window.togglePanelById) window.togglePanelById(targetPanelId);
                    };
                })(panelId)
            };
            item.recentScore += getRecentUsageBoost(item);
            out.push(item);
        }

        return out;
    }

    function getSettingsEntries() {
        var settingsPanels = [
            { id: 'fontSettingsPanel', name: 'Font Settings' },
            { id: 'colorSettingsPanel', name: 'Color Settings' },
            { id: 'taskbarSettingsPanel', name: 'Taskbar Settings' },
            { id: 'windowTopSettingsPanel', name: 'Window Appearance' },
            { id: 'mousePointerSettingsPanel', name: 'Mouse Pointer Settings' },
            { id: 'themeSettingsPanel', name: 'Theme Configuration' },
            { id: 'wallpaperSettingsPanel', name: 'Wallpaper Settings' },
            { id: 'screensaverSettingsPanel', name: 'Screen Saver' },
            { id: 'backupSettingsPanel', name: 'Backup Settings' },
            { id: 'soundSettingsPanel', name: 'Sound Settings' },
            { id: 'mobileSettingsPanel', name: 'Mobile Settings' },
            { id: 'keyboardShortcutsPanel', name: 'Keyboard Shortcuts' },
            { id: 'clipboardManagerPanel', name: 'Clipboard Manager' },
            { id: 'screenshotToolPanel', name: 'Screenshot Tool' },
            { id: 'startupManagerPanel', name: 'Startup Manager' },
            { id: 'roomManagerPanel', name: 'Room Manager' },
            { id: 'systemInfoPanel', name: 'System Information' }
        ];

        var out = [];
        for (var i = 0; i < settingsPanels.length; i += 1) {
            var sp = settingsPanels[i];
            var item = {
                type: 'Setting',
                name: sp.name,
                detail: sp.id,
                icon: '',
                recentKey: 'setting:' + sp.id,
                recentScore: getRecentUsageBoost({ type: 'Setting', detail: sp.id, name: sp.name }),
                keywords: [sp.id, sp.name],
                action: (function (targetPanelId) {
                    return function () {
                        if (window.togglePanelById) window.togglePanelById(targetPanelId);
                    };
                })(sp.id)
            };
            out.push(item);
        }

        return out;
    }

    function dedupeEntries(items) {
        var byKey = new Map();

        for (var i = 0; i < items.length; i += 1) {
            var item = items[i];
            if (!item || !item.name) continue;
            var key = getItemRecentKey(item);

            // Collapse panel/window duplicates to the same key.
            if (item.type === 'Window' || item.type === 'Panel') {
                key = 'panel:' + String(item.detail || item.name || '');
            } else if (item.type === 'Setting') {
                key = 'setting:' + String(item.detail || item.name || '');
            } else if (item.type === 'File') {
                key = 'file:' + String(item.detail || item.name || '');
            } else if (!key) {
                key = String(item.type || 'item') + ':' + String(item.detail || item.name || '');
            }

            var existing = byKey.get(key);
            if (!existing || (item.recentScore || 0) > (existing.recentScore || 0)) {
                byKey.set(key, item);
            }
        }

        return Array.from(byKey.values());
    }

    function appendVfsEntriesAsync() {
        if (!(window.virtualFS && window.virtualFS.list)) return;

        window.virtualFS.list('').then(function (entries) {
            if (!Array.isArray(entries) || entries.length === 0) return;

            var changed = false;
            for (var i = 0; i < entries.length; i += 1) {
                var fileEntry = entries[i];
                if (!fileEntry || !fileEntry.path) continue;

                _index.push({
                    type: 'File',
                    name: fileEntry.name || fileEntry.path,
                    detail: fileEntry.path,
                    icon: '',
                    recentKey: 'file:' + fileEntry.path,
                    recentScore: getRecentUsageBoost({ type: 'File', detail: fileEntry.path, name: fileEntry.name || fileEntry.path }),
                    keywords: [fileEntry.name || '', fileEntry.path],
                    action: null
                });
                changed = true;
            }

            if (changed && _visible) {
                refreshResults();
            }
        }).catch(function () {
            // Ignore VFS listing failures.
        });
    }

    // --- Index building ---

    function buildIndex() {
        var windowEntries = getTaskbarWindowEntries();
        var indexEntries = [];

        indexEntries = indexEntries
            .concat(windowEntries)
            .concat(getInstalledAppEntries(windowEntries))
            .concat(getPanelEntries())
            .concat(getSettingsEntries());

        _index = dedupeEntries(indexEntries);
        appendVfsEntriesAsync();
    }

    // --- Fuzzy matching ---

    function fuzzyMatch(query, text) {
        if (!query || !text) return 0;
        var q = String(query).toLowerCase();
        var t = String(text).toLowerCase();

        // Exact substring match
        if (t.indexOf(q) !== -1) return 100;

        // Word start match
        var words = t.split(/[\s\-_]+/);
        for (var w = 0; w < words.length; w += 1) {
            if (words[w].indexOf(q) === 0) return 82;
        }

        // Character sequence match
        var qi = 0;
        var consecutive = 0;
        var maxConsecutive = 0;
        for (var ti = 0; ti < t.length && qi < q.length; ti += 1) {
            if (t[ti] === q[qi]) {
                qi += 1;
                consecutive += 1;
                if (consecutive > maxConsecutive) maxConsecutive = consecutive;
            } else {
                consecutive = 0;
            }
        }

        if (qi === q.length) return 30 + (maxConsecutive * 10);
        return 0;
    }

    function getScoreForItem(query, item) {
        var q = String(query || '').trim().toLowerCase();
        var recentScore = Number(item && item.recentScore) || 0;

        // No query: show recent/open items immediately.
        if (!q) {
            var typeBoost = item.type === 'Window' ? 90 : (item.type === 'App' ? 55 : 14);
            return recentScore + typeBoost;
        }

        var nameScore = fuzzyMatch(q, item.name);
        var detailScore = fuzzyMatch(q, item.detail) * 0.65;
        var keywordScore = 0;

        if (Array.isArray(item.keywords)) {
            for (var i = 0; i < item.keywords.length; i += 1) {
                var keywordCandidate = fuzzyMatch(q, item.keywords[i]) * 0.75;
                if (keywordCandidate > keywordScore) keywordScore = keywordCandidate;
            }
        }

        var best = Math.max(nameScore, detailScore, keywordScore);
        if (best <= 0) return 0;

        var openWindowBoost = item.type === 'Window' ? 14 : 0;
        return best + (recentScore * 0.35) + openWindowBoost;
    }

    function search(query) {
        var scored = [];
        var q = String(query || '').trim();

        for (var i = 0; i < _index.length; i += 1) {
            var item = _index[i];
            var score = getScoreForItem(q, item);
            if (score > 0) {
                scored.push({ item: item, score: score });
            }
        }

        scored.sort(function (a, b) {
            if (b.score !== a.score) return b.score - a.score;
            return String(a.item.name || '').localeCompare(String(b.item.name || ''));
        });

        var limit = q ? 20 : 14;
        return scored.slice(0, limit).map(function (entry) { return entry.item; });
    }

    // --- UI ---

    function show() {
        buildIndex();
        var overlay = document.getElementById('spotlightOverlay');
        if (!overlay) return;

        overlay.style.display = 'flex';
        _visible = true;
        _selectedIdx = -1;
        _results = [];

        var input = document.getElementById('slInput');
        if (input) {
            input.value = '';
            input.focus();
        }

        refreshResults();
    }

    function hide() {
        var overlay = document.getElementById('spotlightOverlay');
        if (overlay) overlay.style.display = 'none';
        _visible = false;
        _selectedIdx = -1;
    }

    function toggle() {
        if (_visible) hide();
        else show();
    }

    function renderResults(results) {
        var list = document.getElementById('slResults');
        if (!list) return;

        _results = results;
        if (results.length === 0) {
            list.innerHTML = '<div class="sl-no-results">No results found.</div>';
            _selectedIdx = -1;
            return;
        }

        _selectedIdx = 0;
        var html = '';
        for (var i = 0; i < results.length; i += 1) {
            var result = results[i];
            var cls = i === 0 ? 'sl-result sl-result-selected' : 'sl-result';
            html += '<div class="' + cls + '" data-sl-idx="' + i + '">' +
                '<span class="sl-result-type">' + escapeHtml(result.type) + '</span>' +
                '<span class="sl-result-name">' + escapeHtml(result.name) + '</span>' +
                '<span class="sl-result-detail">' + escapeHtml(result.detail) + '</span>' +
                '</div>';
        }

        list.innerHTML = html;
    }

    function selectResult(idx) {
        var list = document.getElementById('slResults');
        if (!list) return;

        var items = list.querySelectorAll('.sl-result');
        for (var i = 0; i < items.length; i += 1) {
            items[i].classList.toggle('sl-result-selected', i === idx);
        }

        _selectedIdx = idx;
        if (items[idx]) items[idx].scrollIntoView({ block: 'nearest' });
    }

    function executeSelected() {
        if (_selectedIdx < 0 || _selectedIdx >= _results.length) return;
        var item = _results[_selectedIdx];

        rememberRecentUsage(item);
        hide();
        if (item.action) item.action();
    }

    function escapeHtml(text) {
        if (!text) return '';
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function refreshResults() {
        var input = document.getElementById('slInput');
        var query = input ? input.value : '';
        renderResults(search(query));
    }

    // --- Events ---

    function init() {
        var input = document.getElementById('slInput');
        if (input) {
            input.addEventListener('input', function () {
                refreshResults();
            });

            input.addEventListener('keydown', function (e) {
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    if (_selectedIdx < _results.length - 1) selectResult(_selectedIdx + 1);
                } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    if (_selectedIdx > 0) selectResult(_selectedIdx - 1);
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    executeSelected();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    hide();
                }
            });
        }

        var overlay = document.getElementById('spotlightOverlay');
        if (overlay) {
            overlay.addEventListener('click', function (e) {
                if (e.target === overlay) {
                    hide();
                    return;
                }
                var resultEl = e.target.closest('.sl-result');
                if (!resultEl) return;

                var idx = parseInt(resultEl.getAttribute('data-sl-idx'), 10);
                if (!isNaN(idx)) {
                    _selectedIdx = idx;
                    executeSelected();
                }
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.spotlightSearch = {
        show: show,
        hide: hide,
        toggle: toggle,
        refresh: refreshResults
    };
})();
