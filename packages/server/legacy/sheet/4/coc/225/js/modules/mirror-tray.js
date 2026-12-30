(function () {
    'use strict';

    var ICON_ID = 'mirrorSyncTrayIcon';
    var BADGE_ID = 'mirrorSyncTrayBadge';
    var POLL_INTERVAL_MS = 2000;
    var _timer = null;
    var _refreshInFlight = false;
    var _lastSignature = '';

    function getManager() {
        return window.mirrorMountManager || null;
    }

    function getBackupManager() {
        return window.BackupManager || null;
    }

    function formatCount(value) {
        var numeric = Math.max(0, Number(value) || 0);
        return numeric > 99 ? '99+' : String(numeric);
    }

    function buildTooltip(status) {
        if (!status || !status.roots) return 'Mirror Sync: No mirrored roots enabled';
        var lines = [];
        lines.push('Mirror Sync: ' + String(status.label || 'Ready'));
        lines.push('Roots: ' + String(status.roots || 0));
        lines.push('Connection: ' + (status.connected ? 'Online' : 'Offline'));
        lines.push('Downloads: ' + String(status.downloading || 0));
        lines.push('Uploads: ' + String((status.uploading || 0) + (status.syncing || 0)));
        lines.push('Unsynced: ' + String((status.dirty || 0) + (status.pending || 0)));
        if (status.remoteFirst) lines.push('Remote-first: active' + (status.remoteFirstReason ? ' (' + status.remoteFirstReason + ')' : ''));
        if (status.failed) lines.push('Failed: ' + String(status.failed || 0));
        if (status.localOnly) lines.push('Local only: ' + String(status.localOnly || 0));
        if (status.remoteOnly) lines.push('Remote-only: ' + String(status.remoteOnly || 0));
        if (status.cachePressureRoots) lines.push('Cache pressure: ' + String(status.cachePressureRoots || 0) + ' root(s)');
        return lines.join('\n');
    }

    function openMirrorPanel() {
        try {
            var backup = getBackupManager();
            if (backup && typeof backup.togglePanel === 'function') {
                backup.togglePanel();
                if (typeof backup.loadMirrorStatus === 'function') {
                    setTimeout(function () {
                        backup.loadMirrorStatus().catch(function () { return false; });
                    }, 50);
                }
                return;
            }
        } catch (e) {
            // ignore
        }
        var menuBtn = document.getElementById('openBackupSettings');
        if (menuBtn) menuBtn.click();
    }

    function ensureIcon() {
        var tray = document.getElementById('systemTray');
        if (!tray) return null;
        var icon = document.getElementById(ICON_ID);
        if (icon) return icon;

        icon = document.createElement('div');
        icon.id = ICON_ID;
        icon.className = 'system-tray-icon mirror-sync-tray-icon hidden state-idle';
        icon.setAttribute('role', 'button');
        icon.setAttribute('tabindex', '0');
        icon.setAttribute('aria-label', 'Mirror sync status');
        icon.innerHTML =
            '<svg class="mirror-sync-icon" viewBox="0 0 20 20" aria-hidden="true">' +
                '<path class="mirror-sync-arrow mirror-sync-arrow-down" d="M5 3h3v6h2l-3.5 4.5L3 9h2z"></path>' +
                '<path class="mirror-sync-arrow mirror-sync-arrow-up" d="M15 17h-3v-6h-2l3.5-4.5L17 11h-2z"></path>' +
                '<circle class="mirror-sync-indicator" cx="15.25" cy="4.75" r="1.6"></circle>' +
            '</svg>' +
            '<span class="system-tray-badge mirror-sync-tray-badge" id="' + BADGE_ID + '" style="display:none;"></span>';

        icon.addEventListener('click', function (event) {
            event.preventDefault();
            openMirrorPanel();
        });
        icon.addEventListener('contextmenu', function (event) {
            event.preventDefault();
            refreshNow(true);
        });
        icon.addEventListener('keydown', function (event) {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openMirrorPanel();
            }
        });

        tray.insertBefore(icon, tray.firstChild || null);
        return icon;
    }

    function applyStatus(status) {
        var icon = ensureIcon();
        if (!icon) return;
        if (!status || !status.roots) {
            icon.className = 'system-tray-icon mirror-sync-tray-icon hidden state-idle';
            icon.style.display = 'none';
            icon.title = 'Mirror Sync: No mirrored roots enabled';
            return;
        }

        icon.style.display = '';
        icon.className = 'system-tray-icon mirror-sync-tray-icon state-' + String(status.state || 'ready');
        icon.title = buildTooltip(status);
        icon.setAttribute('data-state', String(status.state || 'ready'));

        var badge = document.getElementById(BADGE_ID);
        if (badge) {
            var badgeCount = Math.max(0, Number(status.badgeCount) || 0);
            if (badgeCount > 0) {
                badge.style.display = '';
                badge.textContent = formatCount(badgeCount);
            } else {
                badge.style.display = 'none';
                badge.textContent = '';
            }
        }
    }

    function summarizeStatus(status) {
        if (!status) return '';
        return JSON.stringify({
            roots: status.roots || 0,
            connected: !!status.connected,
            state: status.state || 'idle',
            label: status.label || '',
            downloading: status.downloading || 0,
            uploading: status.uploading || 0,
            syncing: status.syncing || 0,
            pending: status.pending || 0,
            failed: status.failed || 0,
            dirty: status.dirty || 0,
            localOnly: status.localOnly || 0,
            remoteOnly: status.remoteOnly || 0,
            cachePressureRoots: status.cachePressureRoots || 0,
            remoteFirst: !!status.remoteFirst,
            remoteFirstReason: status.remoteFirstReason || '',
            badgeCount: status.badgeCount || 0
        });
    }

    function refreshNow(force) {
        var manager = getManager();
        if (!manager || typeof manager.getActivityStatus !== 'function') {
            applyStatus(null);
            return Promise.resolve(null);
        }
        if (_refreshInFlight && !force) return Promise.resolve(null);
        _refreshInFlight = true;
        return manager.getActivityStatus().then(function (status) {
            var signature = summarizeStatus(status);
            if (force || signature !== _lastSignature) {
                _lastSignature = signature;
                applyStatus(status);
            }
            return status;
        }).catch(function () {
            applyStatus({
                roots: 1,
                connected: false,
                state: 'offline',
                label: 'Mirror offline',
                downloading: 0,
                uploading: 0,
                syncing: 0,
                pending: 0,
                failed: 0,
                dirty: 0,
                localOnly: 0,
                remoteOnly: 0,
                cachePressureRoots: 0,
                badgeCount: 0
            });
            return null;
        }).finally(function () {
            _refreshInFlight = false;
        });
    }

    function startPolling() {
        if (_timer) clearInterval(_timer);
        _timer = setInterval(function () {
            refreshNow(false);
        }, POLL_INTERVAL_MS);
    }

    function init() {
        ensureIcon();
        refreshNow(true);
        startPolling();
        window.addEventListener('mirrorStatusChanged', function () { refreshNow(true); });
        window.addEventListener('mirrorRootChanged', function () { refreshNow(true); });
        window.addEventListener('wsFullySubscribed', function () { refreshNow(true); });
        window.addEventListener('visibilitychange', function () {
            if (!document.hidden) refreshNow(true);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        setTimeout(init, 50);
    }

    window.mirrorTray = {
        refresh: function () { return refreshNow(true); }
    };
})();
