// ===== PORTRAIT SERVER SYNC MODULE =====
// Syncs player portrait to public_html/coc/avatar/[characterName].[ext]
// Players only (not keeper). Triggers on upload, character load, and page load.

(function() {
    'use strict';

    var SYNC_DIR = 'public_html/coc/avatar';
    var syncInProgress = false;
    var lastSyncedFilename = null;

    function sanitizeFilename(name) {
        return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, '_').replace(/_+/g, '_').trim();
    }

    function getExtFromDataURL(dataURL) {
        var m = dataURL.match(/^data:image\/([a-zA-Z0-9+.-]+)/);
        if (!m) return 'png';
        var ext = m[1].toLowerCase();
        if (ext === 'jpeg') return 'jpg';
        if (ext === 'svg+xml') return 'svg';
        return ext;
    }

    function getCharName() {
        // Try DOM first
        var nameField = document.getElementById('name');
        if (nameField && nameField.value && nameField.value.trim()) {
            return nameField.value.trim();
        }
        // Fallback: get name from stored character list in localStorage
        try {
            var charId = appStorage.getItem('coc_current_character_id');
            if (charId) {
                var chars = JSON.parse(appStorage.getItem('coc_characters_list') || '[]');
                for (var i = 0; i < chars.length; i++) {
                    if (chars[i].id === charId && chars[i].name) {
                        return chars[i].name.trim();
                    }
                }
            }
        } catch (e) { /* ignore */ }
        return '';
    }

    function getPortraitData() {
        return appStorage.getItem('coc_character_portrait') || '';
    }

    async function syncPortrait(imageData) {
        // Only for players
        if (typeof window.isKeeperMode === 'function' && window.isKeeperMode()) return;
        if (!window.serverFiles) return;
        if (syncInProgress) return;

        var charName = getCharName();
        if (!charName) return;

        if (!imageData) imageData = getPortraitData();
        if (!imageData || !imageData.startsWith('data:image/')) return;

        var ext = getExtFromDataURL(imageData);
        var safeName = sanitizeFilename(charName);
        if (!safeName) return;

        var filename = safeName + '.' + ext;
        var base64 = imageData.split(',')[1];
        if (!base64) return;

        syncInProgress = true;
        try {
            // Ensure directory tree exists
            var parts = SYNC_DIR.split('/');
            var path = '';
            for (var p = 0; p < parts.length; p++) {
                path = path ? path + '/' + parts[p] : parts[p];
                try { await window.serverFiles.mkdir(path); } catch (e) { /* ALREADY_EXISTS ok */ }
            }

            // Clean up old file if name changed
            if (lastSyncedFilename && lastSyncedFilename !== filename) {
                try { await window.serverFiles.deleteFile(SYNC_DIR + '/' + lastSyncedFilename); } catch (e) { /* ignore */ }
            }

            // Clean up different extensions for same character
            try {
                var existing = await window.serverFiles.listDir(SYNC_DIR);
                for (var i = 0; i < existing.length; i++) {
                    var eName = existing[i].name;
                    var eBase = eName.substring(0, eName.lastIndexOf('.'));
                    if (eBase === safeName && eName !== filename) {
                        try { await window.serverFiles.deleteFile(SYNC_DIR + '/' + eName); } catch (e) { /* ignore */ }
                    }
                }
            } catch (e) { /* DIR_NOT_FOUND ok */ }

            await window.serverFiles.uploadFile(filename, base64, SYNC_DIR);
            lastSyncedFilename = filename;
        } catch (e) {
            // Silent fail
        } finally {
            syncInProgress = false;
        }
    }

    async function deletePortrait() {
        if (typeof window.isKeeperMode === 'function' && window.isKeeperMode()) return;
        if (!window.serverFiles) return;

        var charName = getCharName();
        if (!charName) return;
        var safeName = sanitizeFilename(charName);
        if (!safeName) return;

        try {
            var existing = await window.serverFiles.listDir(SYNC_DIR);
            for (var i = 0; i < existing.length; i++) {
                var eName = existing[i].name;
                var eBase = eName.substring(0, eName.lastIndexOf('.'));
                if (eBase === safeName) {
                    try { await window.serverFiles.deleteFile(SYNC_DIR + '/' + eName); } catch (e) { /* ignore */ }
                }
            }
        } catch (e) { /* ignore */ }
        lastSyncedFilename = null;
    }

    // Expose globally
    window.syncPortraitToServer = syncPortrait;
    window.deletePortraitFromServer = deletePortrait;

    // Hook into portrait lifecycle via MutationObserver on the portrait image
    // This catches ALL cases: upload, character load, character switch, import
    function watchPortrait() {
        var img = document.getElementById('portraitImage');
        if (!img) {
            // Image may not exist yet (dynamic sheet), retry
            setTimeout(watchPortrait, 2000);
            return;
        }

        var lastSrc = img.src || '';

        // Watch for src changes on the portrait image
        var observer = new MutationObserver(function(mutations) {
            for (var m = 0; m < mutations.length; m++) {
                if (mutations[m].attributeName === 'src') {
                    var newSrc = img.src || '';
                    if (newSrc && newSrc !== lastSrc && newSrc.startsWith('data:image/')) {
                        lastSrc = newSrc;
                        // Delay to let name field settle
                        setTimeout(function() { syncPortrait(newSrc); }, 500);
                    } else if (!newSrc || newSrc === window.location.href) {
                        // Portrait cleared (src set to '' becomes the page URL)
                        if (lastSrc && lastSrc.startsWith('data:image/')) {
                            lastSrc = '';
                            deletePortrait();
                        }
                    }
                }
            }
        });

        observer.observe(img, { attributes: true, attributeFilter: ['src'] });
    }

    // Initial sync from localStorage on page load — doesn't depend on DOM element timing
    function initialSync() {
        var portraitData = appStorage.getItem('coc_character_portrait');
        if (portraitData && portraitData.startsWith('data:image/')) {
            syncPortrait(portraitData);
        }
    }

    // Start observer for ongoing changes + do initial sync from localStorage
    function init() {
        watchPortrait();
        initialSync();
    }

    // Wait for page load + 3s to ensure login and character data are ready
    if (document.readyState === 'complete') {
        setTimeout(init, 3000);
    } else {
        window.addEventListener('load', function() {
            setTimeout(init, 3000);
        });
    }

})();
