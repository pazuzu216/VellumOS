(function () {
    'use strict';

    var EXPORT_URL = '/terning.html/api/game-backup/export';
    var IMPORT_URL = '/terning.html/api/game-backup/import';
    var MEDIA_TYPE = 'application/vnd.vellum.game-backup';
    var busy = false;

    function getStatusElement() {
        return document.getElementById('backupGameArchiveStatus');
    }

    function setStatus(message, isError) {
        var element = getStatusElement();
        if (!element) return;
        element.textContent = String(message || '');
        element.style.color = isError ? '#a11' : '';
        element.setAttribute('data-state', isError ? 'error' : 'ready');
    }

    function setBusy(nextBusy) {
        busy = !!nextBusy;
        var exportButton = document.getElementById('backupExportGameBtn');
        var importButton = document.getElementById('backupImportGameBtn');
        if (exportButton) exportButton.disabled = busy || !isCompleteGameBackupAvailable();
        if (importButton) importButton.disabled = busy || !isCompleteGameBackupAvailable();
    }

    function isCompleteGameBackupAvailable() {
        try {
            if (!window.loginManager) return false;
            var session = typeof window.loginManager.getSessionState === 'function'
                ? window.loginManager.getSessionState() || {}
                : {};
            var activeGame = typeof window.loginManager.getActiveGameState === 'function'
                ? window.loginManager.getActiveGameState() || {}
                : {};
            return !!(
                session.loggedIn
                && !session.offline
                && session.isGameGM
                && activeGame.verified === true
                && String(activeGame.gameName || '').trim()
            );
        } catch (_error) {
            return false;
        }
    }

    function requireCompleteGameBackupContext() {
        if (!isCompleteGameBackupAvailable()) {
            throw new Error('Enter a game as its GM before exporting or restoring a complete game.');
        }
        var session = window.loginManager.getSessionState() || {};
        var activeGame = window.loginManager.getActiveGameState() || {};
        return {
            username: String(session.username || session.loginUsername || '').trim(),
            gameName: String(activeGame.gameName || '').trim().toLowerCase()
        };
    }

    function formatBytes(value) {
        var bytes = Number(value || 0) || 0;
        if (bytes < 1024) return bytes + ' B';
        var units = ['KB', 'MB', 'GB', 'TB'];
        var amount = bytes;
        var unit = 'B';
        for (var index = 0; index < units.length && amount >= 1024; index += 1) {
            amount /= 1024;
            unit = units[index];
        }
        return amount.toFixed(amount >= 10 ? 1 : 2) + ' ' + unit;
    }

    function filenameFromResponse(response, fallback) {
        var disposition = String(response.headers.get('Content-Disposition') || '');
        var utfMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
        if (utfMatch) {
            try {
                return decodeURIComponent(utfMatch[1].replace(/^"|"$/g, ''));
            } catch (_error) {
                return fallback;
            }
        }
        var plainMatch = disposition.match(/filename="?([^";]+)"?/i);
        return plainMatch ? plainMatch[1] : fallback;
    }

    async function parseErrorResponse(response) {
        var fallback = 'Request failed (' + response.status + ').';
        try {
            var payload = await response.json();
            if (payload && payload.error) return String(payload.error);
        } catch (_error) {
            try {
                var text = await response.text();
                if (text) return text;
            } catch (_textError) {
                // Use the status fallback.
            }
        }
        return fallback;
    }

    async function nativeAlert(message, options) {
        if (typeof window.showCustomAlert === 'function') {
            return window.showCustomAlert(message, options || {});
        }
        window.alert(message);
    }

    async function nativeConfirm(message, options) {
        if (typeof window.showCustomConfirm === 'function') {
            return window.showCustomConfirm(message, options || {});
        }
        return window.confirm(message);
    }

    async function getCurrentRoomForExport() {
        if (!window.rooms) return null;
        if (typeof window.rooms.saveActiveRoomFromCurrent === 'function') {
            var saved = await window.rooms.saveActiveRoomFromCurrent('complete-game-backup', {
                force: true,
                silent: true
            });
            if (saved) return saved;
        }
        if (typeof window.rooms.getActiveAsync === 'function') {
            return window.rooms.getActiveAsync();
        }
        if (typeof window.rooms.getActive === 'function') {
            return window.rooms.getActive();
        }
        return null;
    }

    function saveBlobLocally(filename, blob) {
        var url = URL.createObjectURL(blob);
        var anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(function () {
            URL.revokeObjectURL(url);
        }, 2000);
    }

    async function saveArchive(filename, blob) {
        if (typeof window.showStorageDialog === 'function') {
            return window.showStorageDialog({
                mode: 'save',
                title: 'Export Complete Game',
                message: 'Save the verified game archive.',
                defaultFilename: filename,
                content: blob,
                rawBinary: true,
                noCompress: true,
                mimeType: MEDIA_TYPE,
                allowDownload: true,
                allowHome: true,
                allowServer: true,
                recentApp: 'backup'
            });
        }
        saveBlobLocally(filename, blob);
        return { saved: true, destination: 'download' };
    }

    async function exportCompleteGame() {
        if (busy) return false;
        setBusy(true);
        try {
            var context = requireCompleteGameBackupContext();
            setStatus('Capturing room and verifying game files...', false);
            var room = await getCurrentRoomForExport();
            var response = await fetch(EXPORT_URL, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'X-TSim-Request': '1',
                    'Content-Type': 'application/json',
                    'Accept': MEDIA_TYPE
                },
                body: JSON.stringify({
                    gameName: context.gameName,
                    room: room
                })
            });
            if (!response.ok) throw new Error(await parseErrorResponse(response));

            var contentHash = String(response.headers.get('X-Vellum-Content-Hash') || '');
            var fileCount = Number(response.headers.get('X-Vellum-File-Count') || 0) || 0;
            var contentBytes = Number(response.headers.get('X-Vellum-Content-Bytes') || 0) || 0;
            var fallbackName = context.gameName + '-backup.vellum-game';
            var filename = filenameFromResponse(response, fallbackName);
            var archive = await response.blob();
            if (!archive.size) throw new Error('The server returned an empty game archive.');

            setStatus('Archive verified. Choose where to save it...', false);
            var saveResult = await saveArchive(filename, archive);
            if (!saveResult || !saveResult.saved) {
                setStatus('Complete game export cancelled.', false);
                return false;
            }
            var hashLabel = contentHash ? contentHash.slice(0, 19) + '...' : 'verified';
            setStatus(
                'Exported ' + fileCount + ' files (' + formatBytes(contentBytes) + '), hash ' + hashLabel,
                false
            );
            return true;
        } catch (error) {
            var message = error && error.message ? error.message : String(error || 'Export failed.');
            setStatus('Export failed: ' + message, true);
            await nativeAlert(message, {
                title: 'Complete Game Export Failed',
                type: 'error',
                buttonText: 'OK'
            });
            return false;
        } finally {
            setBusy(false);
        }
    }

    async function openArchiveSource() {
        if (typeof window.showStorageDialog !== 'function') {
            throw new Error('VellumOS storage dialog is unavailable.');
        }
        return window.showStorageDialog({
            mode: 'open',
            title: 'Restore Complete Game',
            message: 'Select a .vellum-game archive for the active game.',
            accept: '.vellum-game,.vgame,' + MEDIA_TYPE + ',application/octet-stream',
            allowFile: true,
            allowHome: true,
            allowServer: true,
            rawBinary: true,
            binary: true,
            allowReferenceFallback: true,
            recentApp: 'backup'
        });
    }

    async function archiveSourceToBlob(source) {
        if (!source) return null;
        if (source.blob instanceof Blob) return source.blob;
        if (source.content instanceof Blob) return source.content;
        if (source.content instanceof ArrayBuffer) {
            return new Blob([source.content], { type: MEDIA_TYPE });
        }
        if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(source.content)) {
            return new Blob([
                source.content.buffer.slice(
                    source.content.byteOffset || 0,
                    (source.content.byteOffset || 0) + source.content.byteLength
                )
            ], { type: MEDIA_TYPE });
        }
        if (source.url) {
            var response = await fetch(source.url, { credentials: 'same-origin', cache: 'no-store' });
            if (!response.ok) throw new Error('Could not read the selected archive (' + response.status + ').');
            return response.blob();
        }
        throw new Error('The selected storage source cannot provide the archive bytes.');
    }

    async function applyRestoredRoom(room, roomFileIncluded) {
        if (!room || !window.rooms || typeof window.rooms.importRoom !== 'function') return;
        await window.rooms.importRoom(room, {
            makeActive: true,
            conflictMode: 'replace',
            deferRemoteSync: roomFileIncluded === true
        });
    }

    async function importCompleteGame() {
        if (busy) return false;
        setBusy(true);
        try {
            var context = requireCompleteGameBackupContext();
            var source = await openArchiveSource();
            if (!source || !source.loaded) {
                setStatus('Complete game restore cancelled.', false);
                return false;
            }
            var archive = await archiveSourceToBlob(source);
            if (!archive || !archive.size) throw new Error('The selected game archive is empty.');

            var confirmed = await nativeConfirm(
                'Restore "' + context.gameName + '" from ' + (source.filename || 'the selected archive')
                + ' (' + formatBytes(archive.size) + ')? Existing game files covered by the archive will be replaced only after verification.',
                {
                    title: 'Restore Complete Game',
                    type: 'warning',
                    confirmText: 'Verify and Restore',
                    cancelText: 'Cancel',
                    confirmDanger: true
                }
            );
            if (!confirmed) {
                setStatus('Complete game restore cancelled.', false);
                return false;
            }

            setStatus('Uploading, verifying and restoring game...', false);
            var response = await fetch(IMPORT_URL, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'X-TSim-Request': '1',
                    'Content-Type': MEDIA_TYPE,
                    'Accept': 'application/json'
                },
                body: archive
            });
            if (!response.ok) throw new Error(await parseErrorResponse(response));
            var result = await response.json();
            if (!result || result.verified !== true || !result.contentHash) {
                throw new Error('The server did not confirm the restored content hash.');
            }
            var roomRestoreWarning = '';
            try {
                await applyRestoredRoom(result.room, result.roomFileIncluded);
            } catch (roomError) {
                roomRestoreWarning = roomError && roomError.message
                    ? roomError.message
                    : String(roomError || 'Room import failed.');
            }
            window.dispatchEvent(new CustomEvent('vellumGameRestored', {
                detail: {
                    gameName: result.game,
                    contentHash: result.contentHash,
                    fileCount: result.fileCount,
                    totalBytes: result.totalBytes
                }
            }));
            setStatus(
                'Restored and verified ' + result.fileCount + ' files (' + formatBytes(result.totalBytes) + ').'
                + (roomRestoreWarning ? ' Room refresh needs a reload.' : ''),
                !!roomRestoreWarning
            );
            if (roomRestoreWarning) {
                await nativeAlert(
                    'The game files and content hash were restored successfully, but the open room could not be refreshed: '
                    + roomRestoreWarning + '. Reload VellumOS to read the restored room from storage.',
                    {
                        title: 'Game Restored; Room Reload Required',
                        type: 'warning',
                        buttonText: 'Continue'
                    }
                );
            }
            var reloadNow = await nativeConfirm(
                'The complete game was restored and its content hash matches. Reload VellumOS now so every open app reads the restored state?',
                {
                    title: 'Restore Verified',
                    type: 'info',
                    confirmText: 'Reload Now',
                    cancelText: 'Later'
                }
            );
            if (reloadNow) window.location.reload();
            return true;
        } catch (error) {
            var message = error && error.message ? error.message : String(error || 'Restore failed.');
            setStatus('Restore failed: ' + message, true);
            await nativeAlert(message, {
                title: 'Complete Game Restore Failed',
                type: 'error',
                buttonText: 'OK'
            });
            return false;
        } finally {
            setBusy(false);
        }
    }

    function refreshAvailability() {
        setBusy(busy);
        var available = isCompleteGameBackupAvailable();
        var exportButton = document.getElementById('backupExportGameBtn');
        var importButton = document.getElementById('backupImportGameBtn');
        var title = available
            ? 'Complete game archive for the active game'
            : 'Enter a game as its GM to use complete game backup';
        if (exportButton) exportButton.title = title;
        if (importButton) importButton.title = title;
    }

    function initialize() {
        var exportButton = document.getElementById('backupExportGameBtn');
        var importButton = document.getElementById('backupImportGameBtn');
        if (exportButton && !exportButton.dataset.gameBackupBound) {
            exportButton.dataset.gameBackupBound = '1';
            exportButton.addEventListener('click', function () {
                exportCompleteGame();
            });
        }
        if (importButton && !importButton.dataset.gameBackupBound) {
            importButton.dataset.gameBackupBound = '1';
            importButton.addEventListener('click', function () {
                importCompleteGame().catch(async function (error) {
                    var message = error && error.message ? error.message : String(error || 'Restore failed.');
                    setStatus('Restore failed: ' + message, true);
                    await nativeAlert(message, {
                        title: 'Complete Game Restore Failed',
                        type: 'error'
                    });
                });
            });
        }
        refreshAvailability();
    }

    window.VellumGameBackup = {
        exportCompleteGame: exportCompleteGame,
        importCompleteGame: importCompleteGame,
        isAvailable: isCompleteGameBackupAvailable,
        refreshAvailability: refreshAvailability
    };

    window.addEventListener('loginStateChanged', refreshAvailability);
    window.addEventListener('vellumosActiveGameRestored', refreshAvailability);
    window.addEventListener('vellumosActiveGameCleared', refreshAvailability);
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize, { once: true });
    } else {
        initialize();
    }
}());
