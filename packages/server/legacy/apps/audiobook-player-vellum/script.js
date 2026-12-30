(function () {
    'use strict';

    var APP_ID = 'audiobook-player-vellum';
    var APP_TITLE = 'Audiobook Player for Vellum';
    var LIBRARY_EXTENSION = '.vellumbook.json';
    var DIRECTORY_STATE_FILE = '.audiobook-player-vellum.json';
    var SESSION_KEY = 'audiobookSession';
    var RECENT_LIBRARIES_KEY = 'recentLibraries';
    var MAX_RECENT_LIBRARIES = 8;
    var DEFAULT_LIBRARY_ROOT = APP_ID + '/current';
    var LOCAL_SESSION_PATH = 'local-session';
    var SLEEP_ACTIVITY_RESET_COOLDOWN_MS = 3000;
    var PLAYBACK_START_THRESHOLD_SECONDS = 1;
    var AUDIO_NAME_RE = /\.(mp3|m4b|aac|mka|weba|wav|ogg|flac|opus|m4a|wma)$/i;
    var MIME_BY_EXTENSION = {
        mp3: 'audio/mpeg',
        m4b: 'audio/mp4',
        m4a: 'audio/mp4',
        aac: 'audio/aac',
        mka: 'audio/x-matroska',
        weba: 'audio/webm',
        wav: 'audio/wav',
        ogg: 'audio/ogg',
        opus: 'audio/ogg',
        flac: 'audio/flac',
        wma: 'audio/x-ms-wma'
    };

    var hasSdkBridge = typeof window.CocAppSDK === 'function';
    var sdk = hasSdkBridge ? new window.CocAppSDK() : createFallbackSdk();
    var playbackPolicy = window.AudiobookPlaybackPolicy || null;
    var playbackSource = window.AudiobookPlaybackSource || null;
    var lifecycleScope = window.VellumAppLifecycle
        ? window.VellumAppLifecycle.createScope('audiobook-playback')
        : null;
    var currentObjectUrl = '';
    var sessionTimer = null;
    var manifestTimer = null;
    var manifestSaveChain = Promise.resolve();
    var sleepTimer = null;
    var lastSleepActivityResetAt = 0;
    var userChangedVolume = false;
    var dirty = false;
    var lastProgressMark = 0;
    var localFilesByPath = Object.create(null);
    var recentLibraries = [];
    var statusSummaryMessage = '';
    var statusNoticeMessage = '';
    var statusNoticeKind = '';
    var backendWaitState = {
        active: false,
        backend: '',
        message: ''
    };
    var emptyLibraryRetryTimer = null;
    var emptyLibraryRetryAttempts = 0;
    var MAX_EMPTY_LIBRARY_RETRY_ATTEMPTS = 5;

    var audioPlayer = document.getElementById('audioPlayer');
    var libraryStatus = document.getElementById('libraryStatus');
    var sleepTimerDisplay = document.getElementById('sleepTimerDisplay');
    var sleepTimerInput = document.getElementById('sleepTimerInput');
    var fadeTimeInput = document.getElementById('fadeTimeInput');
    var skipTimeInput = document.getElementById('skipTimeInput');
    var setSleepTimerBtn = document.getElementById('setSleepTimerBtn');
    var playPauseBtn = document.getElementById('playPauseBtn');
    var fileListElement = document.getElementById('fileList');
    var playlistCount = document.getElementById('playlistCount');
    var directoryInput = document.getElementById('directoryInput');
    var selectDirectoryBtn = document.getElementById('selectDirectoryBtn');
    var newLibraryBtn = document.getElementById('newLibraryBtn');
    var openVfsBtn = document.getElementById('openVfsBtn');
    var openServerBtn = document.getElementById('openServerBtn');
    var saveBtn = document.getElementById('saveBtn');
    var saveAsVfsBtn = document.getElementById('saveAsVfsBtn');
    var saveAsServerBtn = document.getElementById('saveAsServerBtn');
    var importFilesBtn = document.getElementById('importFilesBtn');
    var importFolderBtn = document.getElementById('importFolderBtn');
    var skipBackwardBtn = document.getElementById('skipBackwardBtn');
    var skipForwardBtn = document.getElementById('skipForwardBtn');
    var sleepPresetButtons = Array.prototype.slice.call(document.querySelectorAll('[data-sleep-preset]'));
    var skipPresetButtons = Array.prototype.slice.call(document.querySelectorAll('[data-skip-preset]'));

    var state = defaultState();

    function clearSleepTimer(reason) {
        if (!sleepTimer) return;
        if (typeof sleepTimer.dispose === 'function') sleepTimer.dispose(reason || 'sleep-timer-cleared');
        else clearInterval(sleepTimer);
        sleepTimer = null;
    }

    try {
        startApp();
    } catch (err) {
        showFatalError(err);
    }

    function startApp() {
        bindUi();
        setupMediaSession();
        applyStateToInputs();
        updateSleepTimerDisplay();
        renderFileList();
        refreshStorageUi();
        refreshServerAvailability();
        setTimeout(refreshServerAvailability, 250);
        sdk.window.setTitle(APP_TITLE).catch(noop);
        sdk.on('beforeClose', function () { flushPendingPersistence(); });
        window.addEventListener('localUserLogin', function () { scheduleEmptyLibraryRetry('localUserLogin'); });
        window.addEventListener('userPreferencesReady', function () { scheduleEmptyLibraryRetry('userPreferencesReady'); });
        window.addEventListener('identityContextChanged', function () { scheduleEmptyLibraryRetry('identityContextChanged'); });
        window.addEventListener('beforeunload', function () {
            flushPendingPersistence();
            cleanupObjectUrl();
        });
        loadRecentLibraries()
            .catch(noop)
            .then(function () { return restoreSession(); })
            .catch(noop);
    }

    function defaultState() {
        return {
            title: 'Untitled Book',
            backend: '',
            manifestPath: '',
            mediaDir: '',
            files: [],
            currentIndex: 0,
            currentTime: 0,
            sleepRemaining: 45 * 60,
            sleepTimerValue: 45,
            fadeTimeValue: 60,
            volume: 1,
            skipTime: 10
        };
    }

    function bindUi() {
        if (selectDirectoryBtn) selectDirectoryBtn.addEventListener('click', function () {
            handleSelectDirectoryClick().catch(handleError);
        });
        if (newLibraryBtn) newLibraryBtn.addEventListener('click', newLibrary);
        if (openVfsBtn) openVfsBtn.addEventListener('click', function () { openLibrary('vfs'); });
        if (openServerBtn) openServerBtn.addEventListener('click', function () { openLibrary('server'); });
        if (saveBtn) saveBtn.addEventListener('click', function () { saveLibraryNow(true); });
        if (saveAsVfsBtn) saveAsVfsBtn.addEventListener('click', function () { saveLibraryAs('vfs'); });
        if (saveAsServerBtn) saveAsServerBtn.addEventListener('click', function () { saveLibraryAs('server'); });
        if (directoryInput) directoryInput.addEventListener('change', function () {
            importSelectedFiles(Array.from(directoryInput.files || []), { replaceAll: true });
            directoryInput.value = '';
        });
        if (setSleepTimerBtn) setSleepTimerBtn.addEventListener('click', setSleepTimer);
        if (playPauseBtn) playPauseBtn.addEventListener('click', function () { handlePlayPause().catch(handleError); });
        if (skipBackwardBtn) skipBackwardBtn.addEventListener('click', function () { skipBackward().catch(handleError); });
        if (skipForwardBtn) skipForwardBtn.addEventListener('click', function () { skipForward().catch(handleError); });
        sleepPresetButtons.forEach(function (button) {
            button.addEventListener('click', function () {
                applySleepPreset(button.getAttribute('data-sleep-preset'));
            });
        });
        skipPresetButtons.forEach(function (button) {
            button.addEventListener('click', function () {
                applySkipPreset(button.getAttribute('data-skip-preset'));
            });
        });
        if (document.body) {
            document.body.addEventListener('mousemove', handleAppPointerActivity, { passive: true });
            document.body.addEventListener('wheel', handleAppPointerActivity, { passive: true });
        }

        if (sleepTimerInput) sleepTimerInput.addEventListener('change', function () {
            state.sleepTimerValue = clampNumber(sleepTimerInput.value, 1, 240, 45);
            sleepTimerInput.value = String(state.sleepTimerValue);
            updatePresetButtons();
            schedulePersistence(300);
        });
        if (fadeTimeInput) fadeTimeInput.addEventListener('change', function () {
            state.fadeTimeValue = clampNumber(fadeTimeInput.value, 1, 600, 60);
            fadeTimeInput.value = String(state.fadeTimeValue);
            schedulePersistence(300);
        });
        if (skipTimeInput) skipTimeInput.addEventListener('change', function () {
            state.skipTime = clampNumber(skipTimeInput.value, 1, 240, 10);
            skipTimeInput.value = String(state.skipTime);
            updatePresetButtons();
            schedulePersistence(300);
        });

        audioPlayer.addEventListener('volumechange', function () {
            if (userChangedVolume) {
                state.volume = audioPlayer.volume;
                scheduleSessionOnly(300);
            }
        });
        audioPlayer.addEventListener('play', startSleepTimer);
        audioPlayer.addEventListener('play', updateMediaSessionPlaybackState);
        audioPlayer.addEventListener('play', updatePlayPauseButton);
        audioPlayer.addEventListener('playing', function () {
            clearNoticeStatus();
        });
        audioPlayer.addEventListener('pause', function () {
            clearSleepTimer('playback-paused');
            lastSleepActivityResetAt = 0;
            state.currentTime = audioPlayer.currentTime || 0;
            updateMediaSessionPlaybackState();
            updatePlayPauseButton();
            scheduleSessionOnly(300);
        });
        audioPlayer.addEventListener('timeupdate', function () {
            state.currentTime = audioPlayer.currentTime || 0;
            updateMediaSessionPositionState();
            if (Math.abs(state.currentTime - lastProgressMark) >= 5) {
                lastProgressMark = state.currentTime;
                scheduleSessionOnly(1200);
            }
        });
        audioPlayer.addEventListener('ended', function () {
            playNext().catch(handleError);
            updatePlayPauseButton();
        });
        audioPlayer.addEventListener('input', function () { userChangedVolume = true; });
        document.addEventListener('keydown', function (event) {
            if (event.code === 'MediaPlayPause') {
                if (audioPlayer.paused) audioPlayer.play().catch(noop);
                else audioPlayer.pause();
            }
            if (event.key === 'MediaFastForward' || event.key === 'MediaTrackNext') skipForward().catch(handleError);
            if (event.key === 'MediaRewind' || event.key === 'MediaTrackPrevious') skipBackward().catch(handleError);
        });
    }

    async function handleSelectDirectoryClick() {
        if (dirty && state.files.length && !window.confirm('Replace the current audio directory?')) {
            return;
        }
        var selection = await pickAudioDirectory();
        var source = normalizeDialogBackend(selection && (selection.source || selection.backend) ? (selection.source || selection.backend) : '');
        if (!selection || !selection.selected || !source) return;

        if (source === 'file') {
            prepareLibraryState('local', LOCAL_SESSION_PATH, '');
            if (selection && selection.files && selection.files.length) {
                await importSelectedFiles(Array.from(selection.files || []), { replaceAll: true });
            }
            return;
        }

        if (source === 'vfs' || source === 'server') {
            var selectedDirPath = resolveStorageLocationPath(selection, source);
            if (selectedDirPath) {
                await awaitStorageReadyIfNeeded(source, { timeoutMs: 8000, showStatus: true });
                await loadBackendDirectory(source, selectedDirPath, null);
            }
        }
    }

    async function pickAudioDirectory() {
        if (hasSdkBridge && sdk.fileDialog && typeof sdk.fileDialog.pickDirectory === 'function') {
            var directoryChoice = await sdk.fileDialog.pickDirectory({
                recentApp: APP_ID,
                title: 'Select Audio Directory',
                message: 'Choose where to open the audiobook files from.',
                kindLabel: 'Audio Folder',
                accept: 'audio/*,.mp3,.m4b,.aac,.mka,.weba,.wav,.ogg,.flac,.opus,.m4a',
                directory: true,
                multiple: true,
                pickLocalFiles: true,
                allowHome: true,
                allowServer: true
            });
            if (!directoryChoice) {
                return {
                    selected: false,
                    source: '',
                    files: []
                };
            }
            directoryChoice.source = normalizeDialogBackend(directoryChoice.source || directoryChoice.backend);
            directoryChoice.backend = directoryChoice.source || '';
            if (directoryChoice.source === 'file') {
                directoryChoice.files = Array.from(directoryChoice.files || []);
            }
            return directoryChoice;
        }
        if (!directoryInput) {
            throw new Error('Local directory picker is not available.');
        }
        directoryInput.click();
        return {
            selected: false,
            source: 'file',
            files: []
        };
    }

    async function preparePersistentLibrary(backend) {
        var mediaDir = await pickStorageDirectory(backend);
        if (!mediaDir) return false;
        await loadBackendDirectory(backend, mediaDir, null);
        return true;
    }

    function prepareLibraryState(backend, manifestPath, mediaDir) {
        var preserved = {
            sleepTimerValue: state.sleepTimerValue,
            fadeTimeValue: state.fadeTimeValue,
            skipTime: state.skipTime,
            volume: audioPlayer.volume || state.volume || 1
        };

        cleanupObjectUrl();
        clearSleepTimer('library-changed');
        localFilesByPath = Object.create(null);

        state = defaultState();
        state.backend = backend || '';
        state.manifestPath = manifestPath || '';
        state.mediaDir = mediaDir || '';
        state.title = backend === 'local' ? 'Local Audio Directory' : 'Audiobook Library';
        state.sleepTimerValue = preserved.sleepTimerValue;
        state.fadeTimeValue = preserved.fadeTimeValue;
        state.skipTime = preserved.skipTime;
        state.volume = preserved.volume;
        state.sleepRemaining = state.sleepTimerValue * 60;
        resetEmptyLibraryRetryState();
        clearBackendWaitState();

        clearAudioSource();
        dirty = false;
        lastProgressMark = 0;
        applyStateToInputs();
        renderFileList();
        refreshStorageUi();
    }

    async function pickStorageDirectory(backend) {
        if (!hasSdkBridge || typeof sdk._send !== 'function') {
            throw new Error('Host storage directory picker is not available.');
        }
        var result = await sdk._send('coc-app-pick-storage-directory', {
            backend: backend,
            recentApp: APP_ID
        }, 300000);
        if (!result || !result.selected) return '';
        return resolveStorageLocationPath(result, backend);
    }

    async function loadRecentLibraries() {
        try {
            recentLibraries = normalizeRecentLibraries(await sdk.storage.get(RECENT_LIBRARIES_KEY));
        } catch (err) {
            recentLibraries = [];
        }
    }

    function normalizeRecentLibraries(entries) {
        return (entries || []).map(function (entry) {
            var backend = normalizeDialogBackend(entry && entry.backend);
            var manifestPath = normalizePath(entry && entry.manifestPath);
            if ((backend !== 'vfs' && backend !== 'server') || !manifestPath) return null;
            return {
                backend: backend,
                manifestPath: manifestPath,
                mediaDir: normalizePath(entry && entry.mediaDir),
                title: String(entry && entry.title || deriveRecentTitle(manifestPath)),
                updatedAt: clampNumber(entry && entry.updatedAt, 0, Number.MAX_SAFE_INTEGER, Date.now())
            };
        }).filter(Boolean).sort(function (a, b) {
            return b.updatedAt - a.updatedAt;
        }).slice(0, MAX_RECENT_LIBRARIES);
    }

    function deriveRecentTitle(manifestPath) {
        var fileName = getFileName(manifestPath);
        if (isDirectoryStatePath(manifestPath)) {
            return deriveTitleFromDirectory(getDirName(manifestPath));
        }
        return fileName || 'Audiobook Library';
    }

    function getRecentLibraryDisplayPath(entry) {
        if (!entry) return '';
        if (entry.mediaDir) return entry.mediaDir;
        if (isDirectoryStatePath(entry.manifestPath)) return getDirName(entry.manifestPath);
        return entry.manifestPath;
    }

    function buildRecentLibraryKey(backend, manifestPath) {
        return normalizeDialogBackend(backend) + '|' + normalizePath(manifestPath);
    }

    async function saveRecentLibraries() {
        recentLibraries = normalizeRecentLibraries(recentLibraries);
        if (!recentLibraries.length) {
            if (sdk.storage && typeof sdk.storage.remove === 'function') {
                await sdk.storage.remove(RECENT_LIBRARIES_KEY);
            } else {
                await sdk.storage.set(RECENT_LIBRARIES_KEY, []);
            }
        } else {
            await sdk.storage.set(RECENT_LIBRARIES_KEY, recentLibraries);
        }
    }

    async function rememberLoadedLibrary(backend, manifestPath, title, mediaDir) {
        var normalizedBackend = normalizeDialogBackend(backend);
        var normalizedManifestPath = normalizePath(manifestPath);
        if ((normalizedBackend !== 'vfs' && normalizedBackend !== 'server') || !normalizedManifestPath) return;
        var key = buildRecentLibraryKey(normalizedBackend, normalizedManifestPath);
        var nextEntry = {
            backend: normalizedBackend,
            manifestPath: normalizedManifestPath,
            mediaDir: normalizePath(mediaDir || ''),
            title: String(title || deriveRecentTitle(normalizedManifestPath)),
            updatedAt: Date.now()
        };
        recentLibraries = normalizeRecentLibraries([nextEntry].concat(recentLibraries.filter(function (entry) {
            return buildRecentLibraryKey(entry.backend, entry.manifestPath) !== key;
        })));
        await saveRecentLibraries();
    }

    async function forgetRecentLibrary(index) {
        if (index < 0 || index >= recentLibraries.length) return;
        var entry = recentLibraries[index];
        recentLibraries.splice(index, 1);
        await saveRecentLibraries();
        toast('Forgot ' + (entry.title || 'library') + '.');
    }

    async function restoreSession() {
        var session = null;
        try {
            session = await sdk.storage.get(SESSION_KEY);
            if (!session || !session.backend || (!session.manifestPath && !session.mediaDir)) {
                return restoreMostRecentPersistentLibrary(null);
            }
            if (session.backend === 'local') {
                prepareLibraryState('local', LOCAL_SESSION_PATH, '');
                mergeSessionState(session);
                applyStateToInputs();
                renderFileList();
                refreshStorageUi();
                return true;
            }
            var sessionMediaDir = normalizePath(session.mediaDir || '');
            var sessionManifestPath = normalizePath(session.manifestPath || '');
            await awaitStorageReadyIfNeeded(session.backend, { timeoutMs: 8000, showStatus: true });
            if (sessionMediaDir) {
                await loadBackendDirectory(session.backend, sessionMediaDir, session);
            } else if (isDirectoryStatePath(sessionManifestPath)) {
                await loadBackendDirectory(session.backend, getDirName(sessionManifestPath), session);
            } else {
                await loadLibraryFromPath(session.backend, sessionManifestPath, session);
            }
            toast('Restored ' + state.title);
            return true;
        } catch (err) {
            if (await restoreMostRecentPersistentLibrary(session)) return true;
            setNoticeStatus('Could not restore the last saved book.');
            return false;
        }
    }

    async function restoreMostRecentPersistentLibrary(sessionOverride) {
        if (!recentLibraries.length) return false;
        var entry = recentLibraries[0];
        if (!entry || (entry.backend !== 'vfs' && entry.backend !== 'server') || !entry.manifestPath) return false;
        try {
            var mergedSession = sessionOverride &&
                sessionOverride.backend === entry.backend &&
                normalizePath(sessionOverride.manifestPath) === normalizePath(entry.manifestPath)
                ? sessionOverride
                : null;
            await awaitStorageReadyIfNeeded(entry.backend, { timeoutMs: 8000, showStatus: true });
            if (entry.mediaDir) {
                await loadBackendDirectory(entry.backend, entry.mediaDir, mergedSession);
            } else {
                await loadLibraryFromPath(entry.backend, entry.manifestPath, mergedSession);
            }
            toast('Restored ' + (state.title || entry.title || 'Audiobook Library'));
            return true;
        } catch (err) {
            console.warn('Could not restore the most recent persistent audiobook library.', err);
            return false;
        }
    }

    async function newLibrary() {
        if (dirty && !window.confirm('Discard the current book state?')) return;
        prepareLibraryState('', '', '');
        await persistSessionNow();
        sdk.window.setTitle(APP_TITLE).catch(noop);
        clearNoticeStatus();
        setSummaryStatus('No audio directory selected.');
    }

    async function openLibrary(backend) {
        try {
            var resolvedBackend = normalizeDialogBackend(backend);
            var result = null;
            if (!resolvedBackend && sdk.fileDialog && typeof sdk.fileDialog.open === 'function') {
                if (typeof sdk.fileDialog.openReference === 'function') {
                    result = await sdk.fileDialog.openReference({
                        recentApp: APP_ID,
                        title: 'Open Audiobook Library',
                        message: 'Choose a saved audiobook library from Home or Server.',
                        accept: LIBRARY_EXTENSION + ',.json,application/json',
                        allowFile: false,
                        allowHome: true,
                        allowServer: true,
                        allowReferenceFallback: true
                    });
                } else {
                    result = await sdk.fileDialog.open({
                        recentApp: APP_ID,
                        title: 'Open Audiobook Library',
                        message: 'Choose a saved audiobook library from Home or Server.',
                        accept: LIBRARY_EXTENSION + ',.json,application/json',
                        allowFile: false,
                        allowHome: true,
                        allowServer: true,
                        referenceOnly: true,
                        loadContent: false,
                        allowReferenceFallback: true
                    });
                }
                resolvedBackend = normalizeDialogBackend(result && (result.source || result.backend));
            } else {
                result = resolvedBackend === 'vfs'
                    ? await sdk.fileDialog.openFromVfs({ recentApp: APP_ID })
                    : await openServerDialog({ recentApp: APP_ID });
            }
            if (!result) return;
            if (resolvedBackend !== 'vfs' && resolvedBackend !== 'server') {
                throw new Error('Open audiobook libraries from Home or Server.');
            }

            var selectedPath = resolveStorageLocationPath(result, resolvedBackend);
            if (selectedPath) {
                await loadLibraryFromPath(resolvedBackend, selectedPath, null);
                toast('Opened ' + state.title);
                return;
            }

            if (!resolvedBackend && sdk.fileDialog && typeof sdk.fileDialog.open === 'function') {
                result = await sdk.fileDialog.open({
                    recentApp: APP_ID,
                    title: 'Open Audiobook Library',
                    message: 'Choose a saved audiobook library from Home or Server.',
                    accept: LIBRARY_EXTENSION + ',.json,application/json',
                    allowFile: false,
                    allowHome: true,
                    allowServer: true
                });
                resolvedBackend = normalizeDialogBackend(result && result.source);
            }
            if (!result || !result.loaded || result.content == null) return;
            await loadLibraryFromContent(resolvedBackend, result.path || result.backendPath || '', result.content, null);
            toast('Opened ' + state.title);
        } catch (err) {
            handleError(err);
        }
    }

    async function loadLibraryFromPath(backend, manifestPath, sessionOverride) {
        if (isDirectoryStatePath(manifestPath)) {
            await loadBackendDirectory(backend, getDirName(manifestPath), sessionOverride || null);
            return;
        }
        var content = backend === 'vfs'
            ? await readTextFromVfs(manifestPath)
            : await readTextFromServer(manifestPath);
        await loadLibraryFromContent(backend, manifestPath, content, sessionOverride || null);
    }

    async function loadBackendDirectory(backend, directoryPath, sessionOverride) {
        var normalizedDir = normalizePath(directoryPath);
        var manifestPath = getDirectoryStatePath(normalizedDir);
        var manifest = null;
        try {
            var content = backend === 'vfs'
                ? await readTextFromVfs(manifestPath)
                : await readTextFromServer(manifestPath);
            manifest = JSON.parse(String(content || ''));
        } catch (err) {
            manifest = null;
        }

        var manifestEntries = normalizeFileEntries(manifest && manifest.files);
        var audioEntries = await listAudioDirectoryEntriesWithFallback(backend, normalizedDir, manifestEntries);
        localFilesByPath = Object.create(null);
        state = defaultState();
        state.backend = backend || '';
        state.manifestPath = manifestPath;
        state.mediaDir = normalizedDir;
        state.title = (manifest && manifest.title) || deriveTitleFromDirectory(normalizedDir);
        state.files = audioEntries;
        state.currentIndex = clampNumber(manifest && manifest.currentIndex, 0, Math.max(0, state.files.length - 1), 0);
        state.currentTime = clampNumber(manifest && manifest.currentTime, 0, Number.MAX_SAFE_INTEGER, 0);
        state.sleepRemaining = clampNumber(manifest && manifest.sleepRemaining, 0, Number.MAX_SAFE_INTEGER, 45 * 60);
        state.sleepTimerValue = clampNumber(manifest && manifest.sleepTimerValue, 1, 240, 45);
        state.fadeTimeValue = clampNumber(manifest && manifest.fadeTimeValue, 1, 600, 60);
        state.volume = clampNumber(manifest && manifest.volume, 0, 1, 1);
        state.skipTime = clampNumber(manifest && manifest.skipTime, 1, 240, 10);
        dirty = false;
        lastProgressMark = state.currentTime;
        cleanupObjectUrl();
        clearAudioSource();
        if (sessionOverride && sessionOverride.backend === backend && sessionOverride.manifestPath === manifestPath) {
            mergeSessionState(sessionOverride);
        }
        applyStateToInputs();
        if (state.files.length) {
            clearBackendWaitState();
        } else if (backend === 'vfs' || backend === 'server') {
            setBackendWaitState(
                backend,
                'Waiting for ' + getBackendLabel(backend) + ' to finish starting. This can take a few seconds after startup. The library will load automatically.'
            );
        }
        renderFileList();
        refreshStorageUi();
        await rememberLoadedLibrary(backend, manifestPath, state.title, normalizedDir);
        await persistSessionNow();
        await saveLibraryNow(false).catch(noop);
        if (state.files.length) {
            resetEmptyLibraryRetryState();
            try {
                await loadTrackAtIndex(state.currentIndex, state.currentTime, true);
                highlightPlayingFile();
                scheduleSessionOnly(300);
            } catch (err) {
                setNoticeStatus('Loaded directory, but could not start playback: ' + (err && err.message ? err.message : 'Unknown error') + '.', 'error');
                console.error(err);
            }
        } else {
            scheduleEmptyLibraryRetry('loadBackendDirectory-empty');
            if (backend === 'vfs' || backend === 'server') {
                setNoticeStatus('Waiting for ' + getBackendLabel(backend) + ' to finish starting. The track list will retry automatically.');
                setSummaryStatus((state.title || 'Audiobook Library') + ' - waiting for ' + getBackendLabel(backend));
            } else {
                clearBackendWaitState();
                clearNoticeStatus();
                setSummaryStatus((state.title || 'Audiobook Library') + ' - 0 tracks - ' + getBackendLabel(state.backend));
            }
        }
    }

    async function loadLibraryFromContent(backend, manifestPath, content, sessionOverride) {
        var manifest = JSON.parse(String(content || ''));
        hydrateState(manifest, backend, manifestPath);
        clearBackendWaitState();
        if (sessionOverride && sessionOverride.backend === backend && sessionOverride.manifestPath === manifestPath) {
            mergeSessionState(sessionOverride);
        }
        applyStateToInputs();
        renderFileList();
        refreshStorageUi();
        await rememberLoadedLibrary(backend, manifestPath, state.title, state.mediaDir);
        await persistSessionNow();
    }

    function hydrateState(manifest, backend, manifestPath) {
        localFilesByPath = Object.create(null);
        state = defaultState();
        state.title = manifest.title || state.title;
        state.backend = backend || '';
        state.manifestPath = manifestPath || '';
        state.mediaDir = manifest.mediaDir || deriveMediaDir(manifestPath || '');
        state.files = normalizeFileEntries(manifest.files || []);
        state.currentIndex = clampNumber(manifest.currentIndex, 0, Math.max(0, state.files.length - 1), 0);
        state.currentTime = clampNumber(manifest.currentTime, 0, Number.MAX_SAFE_INTEGER, 0);
        state.sleepRemaining = clampNumber(manifest.sleepRemaining, 0, Number.MAX_SAFE_INTEGER, 45 * 60);
        state.sleepTimerValue = clampNumber(manifest.sleepTimerValue, 1, 240, 45);
        state.fadeTimeValue = clampNumber(manifest.fadeTimeValue, 1, 600, 60);
        state.volume = clampNumber(manifest.volume, 0, 1, 1);
        state.skipTime = clampNumber(manifest.skipTime, 1, 240, 10);
        dirty = false;
        lastProgressMark = state.currentTime;
        cleanupObjectUrl();
        clearAudioSource();
    }

    function mergeSessionState(session) {
        state.title = session.title || state.title;
        state.currentIndex = clampNumber(session.currentIndex, 0, Math.max(0, state.files.length - 1), state.currentIndex);
        state.currentTime = clampNumber(session.currentTime, 0, Number.MAX_SAFE_INTEGER, state.currentTime);
        state.sleepRemaining = clampNumber(session.sleepRemaining, 0, Number.MAX_SAFE_INTEGER, state.sleepRemaining);
        state.sleepTimerValue = clampNumber(session.sleepTimerValue, 1, 240, state.sleepTimerValue);
        state.fadeTimeValue = clampNumber(session.fadeTimeValue, 1, 600, state.fadeTimeValue);
        state.volume = clampNumber(session.volume, 0, 1, state.volume);
        state.skipTime = clampNumber(session.skipTime, 1, 240, state.skipTime);
        lastProgressMark = state.currentTime;
    }

    async function saveLibraryAs(backend, showToastOnSuccess) {
        try {
            var resolvedBackend = normalizeDialogBackend(backend);
            if (resolvedBackend === 'server' && !hasServerDialogs()) {
                throw new Error('Server storage is not available in this host.');
            }

            var defaultName = makeSafeFilename(state.title || 'untitled-book') + LIBRARY_EXTENSION;
            var manifestText = buildManifestText();
            var result;
            if (!resolvedBackend && sdk.fileDialog && typeof sdk.fileDialog.save === 'function') {
                result = await sdk.fileDialog.save(manifestText, defaultName, {
                    recentApp: APP_ID,
                    title: 'Save Audiobook Library',
                    message: 'Choose where to save the audiobook library.',
                    mimeType: 'application/json',
                    rawText: true,
                    allowFile: false,
                    allowHome: true,
                    allowServer: true,
                    allowDownload: false
                });
                resolvedBackend = normalizeDialogBackend(result && (result.dest || result.destination));
            } else {
                result = resolvedBackend === 'vfs'
                    ? await sdk.fileDialog.saveToVfs(manifestText, defaultName, {
                        recentApp: APP_ID,
                        mimeType: 'application/json'
                    })
                    : await saveServerDialog(defaultName, manifestText, {
                        recentApp: APP_ID,
                        rawText: true
                    });
            }
            if (!result || !result.saved || !result.path) return false;
            if (resolvedBackend !== 'vfs' && resolvedBackend !== 'server') {
                throw new Error('Save audiobook libraries to Home or Server.');
            }

            var previousBackend = state.backend;
            var previousMediaDir = state.mediaDir;
            var previousFiles = state.files.slice();
            var newManifestPath = result.path;
            var newMediaDir = deriveMediaDir(newManifestPath);
            if (previousFiles.length > 0 && previousBackend &&
                (previousBackend !== resolvedBackend || normalizePath(previousMediaDir) !== normalizePath(newMediaDir))) {
                state.files = await copyFilesToBackend(previousFiles, previousBackend, resolvedBackend, newMediaDir);
            }

            state.backend = resolvedBackend;
            state.manifestPath = newManifestPath;
            state.mediaDir = newMediaDir;
            await ensureDir(resolvedBackend, newMediaDir);
            await saveLibraryNow(false);
            await rememberLoadedLibrary(resolvedBackend, state.manifestPath, state.title, state.mediaDir);
            if (showToastOnSuccess !== false) {
                toast('Saved ' + state.title + ' to ' + getBackendLabel(resolvedBackend) + '.');
            }
            return true;
        } catch (err) {
            handleError(err);
            return false;
        }
    }

    async function saveLibraryNow(showToastOnSuccess) {
        if (!state.backend || !state.manifestPath) {
            toast('Select Audio Directory first.');
            return false;
        }
        if (state.backend !== 'vfs' && state.backend !== 'server') {
            await persistSessionNow();
            dirty = false;
            refreshStorageUi();
            return false;
        }
        return enqueueManifestSave(async function () {
            if (state.backend === 'vfs') await writeTextToVfs(state.manifestPath, buildManifestText());
            else await writeTextToServer(state.manifestPath, buildManifestText());
            dirty = false;
            await persistSessionNow();
            refreshStorageUi();
            if (showToastOnSuccess) toast('Saved ' + state.title + '.');
            return true;
        });
    }

    async function importSelectedFiles(files, options) {
        try {
            var audioFiles = normalizeImportedFiles(files);
            var replaceAll = !options || options.replaceAll !== false;
            if (!audioFiles.length) {
                toast('No audio files selected.');
                return;
            }
            if (!state.backend || !state.manifestPath) {
                toast('Select Audio Directory first.');
                return;
            }

            var derivedTitle = detectImportedTitle(audioFiles);
            if (derivedTitle) state.title = derivedTitle;

            var merged = {};
            if (!replaceAll) {
                state.files.forEach(function (entry) {
                    merged[entry.path.toLowerCase()] = Object.assign({}, entry);
                });
            }

            if (state.backend === 'local') {
                localFilesByPath = Object.create(null);
                for (var li = 0; li < audioFiles.length; li++) {
                    var localFile = audioFiles[li];
                    var localPath = normalizePath(makeImportedEntryPath(localFile));
                    localFilesByPath[localPath] = localFile;
                    merged[localPath.toLowerCase()] = {
                        name: localFile.name,
                        path: localPath,
                        mimeType: localFile.type || guessMimeType(localFile.name),
                        size: localFile.size || 0
                    };
                }
            } else {
                await ensureDir(state.backend, state.mediaDir);
                for (var i = 0; i < audioFiles.length; i++) {
                    var file = audioFiles[i];
                    var relativePath = makeImportedEntryPath(file);
                    var targetPath = joinPath(state.mediaDir, relativePath);
                    if (state.backend === 'vfs') {
                        await writeBinaryArrayBufferToVfs(targetPath, await file.arrayBuffer(), file.type || guessMimeType(file.name));
                    } else {
                        await writeServerBlob(targetPath, file, file.type || guessMimeType(file.name));
                    }
                    merged[targetPath.toLowerCase()] = {
                        name: file.name,
                        path: targetPath,
                        mimeType: file.type || guessMimeType(file.name),
                        size: file.size || 0
                    };
                }
            }

            state.files = Object.keys(merged).map(function (key) { return merged[key]; }).sort(compareFileEntries);
            if (state.currentIndex >= state.files.length) {
                state.currentIndex = Math.max(0, state.files.length - 1);
                state.currentTime = 0;
            }
            dirty = true;
            renderFileList();
            if (state.backend === 'local') {
                await persistSessionNow();
                refreshStorageUi();
            } else {
                await saveLibraryNow(false);
            }
            toast('Imported ' + audioFiles.length + ' audio file' + (audioFiles.length === 1 ? '' : 's') + '.');
        } catch (err) {
            handleError(err);
        }
    }

    async function playSelectedFile() {
        if (!state.files.length) return;
        try {
            await loadTrackAtIndex(state.currentIndex, state.currentTime, true);
            highlightPlayingFile();
            scheduleSessionOnly(300);
        } catch (err) {
            handleError(err);
        }
    }

    async function handlePlayPause() {
        if (!state.files.length) {
            toast('Select Audio Directory first.');
            return;
        }
        if (!hasAudioSource()) {
            await playSelectedFile();
            return;
        }
        if (audioPlayer.paused) {
            try {
                await audioPlayer.play();
            } catch (err) {
                handleError(err);
            }
            return;
        }
        audioPlayer.pause();
    }

    function applySleepPreset(value) {
        state.sleepTimerValue = clampNumber(value, 1, 240, 45);
        sleepTimerInput.value = String(state.sleepTimerValue);
        state.sleepRemaining = state.sleepTimerValue * 60;
        audioPlayer.volume = state.volume;
        updateSleepTimerDisplay();
        updatePresetButtons();
        if (state.files.length && !audioPlayer.paused) {
            startSleepTimer({ resetRemaining: true });
        }
        schedulePersistence(300);
    }

    function applySkipPreset(value) {
        state.skipTime = clampNumber(value, 1, 240, 10);
        skipTimeInput.value = String(state.skipTime);
        updatePresetButtons();
        schedulePersistence(300);
    }

    async function playNext() {
        if (!state.files.length) return;
        state.currentIndex = (state.currentIndex + 1) % state.files.length;
        state.currentTime = 0;
        await loadTrackAtIndex(state.currentIndex, 0, true);
        highlightPlayingFile();
        scheduleSessionOnly(300);
    }

    async function skipBackward() {
        if (!state.files.length) return;
        var remainingTime = (audioPlayer.currentTime || state.currentTime) - (state.skipTime * 60);
        var targetIndex = state.currentIndex;
        while (remainingTime < 0 && targetIndex > 0) {
            targetIndex--;
            await loadTrackAtIndex(targetIndex, 0, false);
            remainingTime += audioPlayer.duration || 0;
        }
        if (remainingTime < 0) remainingTime = 0;
        await loadTrackAtIndex(targetIndex, remainingTime, true);
        highlightPlayingFile();
        scheduleSessionOnly(300);
    }

    async function skipForward() {
        if (!state.files.length) return;
        var targetIndex = state.currentIndex;
        var remainingTime = (audioPlayer.currentTime || state.currentTime) + (state.skipTime * 60);
        var currentDuration = audioPlayer.duration || 0;
        while (currentDuration > 0 && remainingTime > currentDuration && targetIndex < state.files.length - 1) {
            remainingTime -= currentDuration;
            targetIndex++;
            await loadTrackAtIndex(targetIndex, 0, false);
            currentDuration = audioPlayer.duration || 0;
        }
        if (currentDuration > 0) remainingTime = Math.min(remainingTime, currentDuration);
        await loadTrackAtIndex(targetIndex, remainingTime, true);
        highlightPlayingFile();
        scheduleSessionOnly(300);
    }

    async function loadTrackAtIndex(index, startTime, autoplay) {
        if (!state.files[index]) return false;
        var entry = state.files[index];
        var loadResult = null;
        clearNoticeStatus();
        try {
            var sourceUrl = await createPlaybackUrl(entry, { preferDirect: true });
            loadResult = await assignAudioSource(sourceUrl, startTime, autoplay, entry);
        } catch (directErr) {
            if (state.backend === 'local') throw directErr;
            var fallbackDecision = evaluateLegacyPlaybackFallback(entry, directErr);
            if (!fallbackDecision.allowed) {
                throw buildFallbackDeniedError(entry, directErr, fallbackDecision);
            }
            try {
                var fallbackUrl = await createPlaybackUrl(entry, {
                    forceLegacy: true,
                    fallbackDecision: fallbackDecision,
                    directError: directErr
                });
                loadResult = await assignAudioSource(fallbackUrl, startTime, autoplay, entry);
            } catch (fallbackErr) {
                throw createPlaybackError(
                    'fallback-failed',
                    'Streaming failed, and the size-limited memory fallback also failed for "' +
                        String(entry.name || 'track') + '": ' + getErrorMessage(fallbackErr),
                    fallbackErr
                );
            }
        }
        state.currentIndex = index;
        state.currentTime = startTime || 0;
        lastProgressMark = state.currentTime;
        refreshStorageUi();
        updateMediaSession();
        if (loadResult && loadResult.autoplayBlocked) {
            setNoticeStatus('Loaded ' + String(entry.name || 'track') + '. Press Play to start playback.');
        } else if (autoplay) {
            scheduleAutoplayVerification(entry, startTime || 0);
        }
        return true;
    }

    async function createPlaybackUrl(entry, options) {
        var opts = options || {};
        cleanupObjectUrl();
        if (state.backend === 'local') {
            var localFile = localFilesByPath[normalizePath(entry.path || entry.name || '')];
            if (!localFile) {
                throw new Error('Local audio files are no longer available. Select Audio Directory again.');
            }
            currentObjectUrl = URL.createObjectURL(localFile);
            return currentObjectUrl;
        }

        if (!opts.forceLegacy) {
            var directUrl = state.backend === 'vfs'
                ? await getDirectVfsPlaybackUrl(entry.path)
                : getDirectServerPlaybackUrl(entry.path);
            if (directUrl) {
                currentObjectUrl = /^blob:/i.test(String(directUrl || '')) ? directUrl : '';
                return directUrl;
            }
            throw createPlaybackError(
                'stream-unavailable',
                'No streamable URL is available for "' + String(entry.name || 'track') + '".'
            );
        }

        var fallbackDecision = opts.fallbackDecision || evaluateLegacyPlaybackFallback(entry, opts.directError);
        if (!fallbackDecision.allowed) {
            throw buildFallbackDeniedError(entry, opts.directError, fallbackDecision);
        }
        var payload = state.backend === 'vfs'
            ? await readBinaryBase64FromVfs(entry.path, fallbackDecision.limitBytes)
            : await readBinaryBlobFromServer(entry.path, fallbackDecision.limitBytes);
        currentObjectUrl = state.backend === 'vfs'
            ? createObjectUrlFromBase64(
                payload.base64,
                payload.mimeType || entry.mimeType || guessMimeType(entry.name)
            )
            : URL.createObjectURL(payload.blob);
        return currentObjectUrl;
    }

    function createPlaybackError(kind, message, cause) {
        var error = new Error(String(message || 'Audio playback failed.'));
        error.playbackFailureKind = String(kind || 'unknown');
        if (cause) error.cause = cause;
        return error;
    }

    function getErrorMessage(error) {
        return String(error && error.message ? error.message : error || 'Unknown error');
    }

    function evaluateLegacyPlaybackFallback(entry, directError) {
        if (!playbackPolicy || typeof playbackPolicy.evaluateLegacyFallback !== 'function') {
            return {
                allowed: false,
                reason: 'policy-unavailable',
                mode: 'unknown',
                failureKind: String(directError && directError.playbackFailureKind || 'unknown'),
                size: Number(entry && entry.size || 0) || 0,
                limitBytes: 0
            };
        }
        return playbackPolicy.evaluateLegacyFallback(
            entry,
            directError && directError.playbackFailureKind || 'unknown'
        );
    }

    function buildFallbackDeniedError(entry, directError, decision) {
        var fileName = String(entry && (entry.name || entry.path) || 'track');
        var directMessage = getErrorMessage(directError);
        var reason = String(decision && decision.reason || 'unsafe-failure');
        var message = directMessage;
        if (reason === 'constrained-client') {
            message += ' Full-file Blob/base64 fallback is disabled on this constrained client.';
        } else if (reason === 'file-too-large') {
            message += ' Full-file memory fallback was blocked because "' + fileName + '" is ' +
                formatPlaybackBytes(decision.size) + '; the safety limit is ' +
                formatPlaybackBytes(decision.limitBytes) + '.';
        } else if (reason === 'unknown-size') {
            message += ' Full-file memory fallback was blocked because the file size is unknown.';
        } else if (reason === 'codec-failure') {
            message += ' Memory fallback was not attempted because it cannot repair a codec/decode error.';
        } else if (reason === 'policy-unavailable') {
            message += ' Memory fallback was blocked because the playback safety policy is unavailable.';
        } else {
            message += ' Full-file memory fallback was not attempted for this type of playback error.';
        }
        return createPlaybackError(
            directError && directError.playbackFailureKind || 'streaming-failed',
            message,
            directError
        );
    }

    function formatPlaybackBytes(bytes) {
        if (playbackPolicy && typeof playbackPolicy.formatBytes === 'function') {
            return playbackPolicy.formatBytes(bytes);
        }
        return String(Math.max(0, Number(bytes) || 0)) + ' bytes';
    }

    function assignAudioSource(sourceUrl, startTime, autoplay, entry) {
        return new Promise(function (resolve, reject) {
            var fileName = String(entry && (entry.name || entry.path) || 'track').trim() || 'track';
            var mimeType = String(entry && (entry.mimeType || guessMimeType(entry.name || entry.path || '')) || '').trim() || 'application/octet-stream';
            var onLoaded = function () {
                audioPlayer.removeEventListener('loadedmetadata', onLoaded);
                audioPlayer.removeEventListener('error', onError);
                audioPlayer.currentTime = clampNumber(startTime, 0, audioPlayer.duration || Number.MAX_SAFE_INTEGER, 0);
                if (!autoplay) {
                    resolve({ autoplayBlocked: false });
                    return;
                }
                var playPromise = null;
                try {
                    playPromise = audioPlayer.play();
                } catch (playErr) {
                    reject(createPlaybackError('playback-start', 'Track loaded but playback could not start: ' + getErrorMessage(playErr), playErr));
                    return;
                }
                Promise.resolve(playPromise).then(function () {
                    waitForPlaybackStart(audioPlayer.currentTime || startTime || 0, 2200).then(function (started) {
                        resolve({ autoplayBlocked: !started });
                    }).catch(function () {
                        resolve({ autoplayBlocked: true });
                    });
                }).catch(function (playErr) {
                    var playName = String(playErr && playErr.name || '').trim();
                    var playMessage = String(playErr && playErr.message || '').trim();
                    if (playName === 'NotAllowedError' || /gesture|user activation|user interaction|play\(\) failed/i.test(playMessage)) {
                        resolve({ autoplayBlocked: true });
                        return;
                    }
                    reject(createPlaybackError('playback-start', 'Track loaded but playback could not start: ' + (playMessage || playName || 'unknown error'), playErr));
                });
            };
            var onError = function () {
                audioPlayer.removeEventListener('loadedmetadata', onLoaded);
                audioPlayer.removeEventListener('error', onError);
                var mediaError = audioPlayer && audioPlayer.error ? audioPlayer.error : null;
                var classified = playbackPolicy && typeof playbackPolicy.classifyMediaError === 'function'
                    ? playbackPolicy.classifyMediaError(mediaError)
                    : { kind: 'unknown', message: 'The browser reported an audio playback error.' };
                var browserDetail = mediaError && mediaError.message ? ' Browser detail: ' + mediaError.message : '';
                reject(createPlaybackError(
                    classified.kind,
                    classified.message + ' File: "' + fileName + '" (' + mimeType + ').' + browserDetail,
                    mediaError
                ));
            };
            audioPlayer.addEventListener('loadedmetadata', onLoaded, { once: true });
            audioPlayer.addEventListener('error', onError, { once: true });
            if (playbackSource && typeof playbackSource.assign === 'function') {
                playbackSource.assign(audioPlayer, sourceUrl);
            } else {
                while (audioPlayer.firstChild) audioPlayer.removeChild(audioPlayer.firstChild);
                audioPlayer.src = sourceUrl;
                audioPlayer.load();
            }
        });
    }

    function scheduleAutoplayVerification(entry, expectedStartTime) {
        var expectedIndex = state.currentIndex;
        var expectedPath = normalizePath(entry && (entry.path || entry.name || ''));
        var baseline = clampNumber(expectedStartTime, 0, Number.MAX_SAFE_INTEGER, 0);
        setTimeout(function () {
            if (!hasAudioSource()) return;
            if (state.currentIndex !== expectedIndex) return;
            var currentEntry = state.files[state.currentIndex];
            var currentPath = normalizePath(currentEntry && (currentEntry.path || currentEntry.name || ''));
            if (currentPath !== expectedPath) return;
            var currentTime = Number(audioPlayer.currentTime || 0) || 0;
            var progressed = currentTime >= baseline + PLAYBACK_START_THRESHOLD_SECONDS;
            var actuallyRunning = !audioPlayer.paused && !audioPlayer.ended && progressed;
            if (!actuallyRunning) {
                setNoticeStatus('Loaded ' + String(entry && (entry.name || 'track') || 'track') + '. Press Play to start playback.');
            }
        }, 2800);
    }

    function waitForPlaybackStart(baseTime, timeoutMs) {
        return new Promise(function (resolve) {
            var settled = false;
            var startMark = clampNumber(baseTime, 0, Number.MAX_SAFE_INTEGER, 0);
            var timer = null;

            function cleanup() {
                audioPlayer.removeEventListener('playing', onPlaying);
                audioPlayer.removeEventListener('timeupdate', onTimeUpdate);
                audioPlayer.removeEventListener('pause', onPause);
                audioPlayer.removeEventListener('error', onError);
                if (timer) clearTimeout(timer);
            }

            function finish(value) {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(!!value);
            }

            function onPlaying() {
                if ((audioPlayer.currentTime || 0) >= startMark + PLAYBACK_START_THRESHOLD_SECONDS) {
                    finish(true);
                }
            }

            function onTimeUpdate() {
                if ((audioPlayer.currentTime || 0) >= startMark + PLAYBACK_START_THRESHOLD_SECONDS) {
                    finish(true);
                }
            }

            function onPause() {
                finish(false);
            }

            function onError() {
                finish(false);
            }

            audioPlayer.addEventListener('playing', onPlaying);
            audioPlayer.addEventListener('timeupdate', onTimeUpdate);
            audioPlayer.addEventListener('pause', onPause);
            audioPlayer.addEventListener('error', onError);

            timer = setTimeout(function () {
                finish(!audioPlayer.paused && !audioPlayer.ended && ((audioPlayer.currentTime || 0) >= startMark + PLAYBACK_START_THRESHOLD_SECONDS));
            }, timeoutMs || 2200);
        });
    }

    function startSleepTimer(options) {
        var resetRemaining = !!(options && options.resetRemaining);
        clearSleepTimer('sleep-timer-restarted');
        lastSleepActivityResetAt = 0;
        userChangedVolume = false;
        if (resetRemaining || !Number.isFinite(state.sleepRemaining) || state.sleepRemaining <= 0) {
            state.sleepRemaining = state.sleepTimerValue * 60;
        }
        var sleepTick = function () {
            state.sleepRemaining -= 1;
            updateSleepTimerDisplay();
            if (state.sleepRemaining <= state.fadeTimeValue) {
                var fadeProgress = 1 - (state.sleepRemaining / state.fadeTimeValue);
                audioPlayer.volume = state.volume * Math.pow(1 - fadeProgress, 2);
            }
            if (state.sleepRemaining <= 0) {
                clearSleepTimer('sleep-timer-finished');
                audioPlayer.pause();
                audioPlayer.volume = state.volume;
                state.sleepRemaining = state.sleepTimerValue * 60;
                updateSleepTimerDisplay();
            }
            if (state.sleepRemaining % 5 === 0) scheduleSessionOnly(900);
        };
        sleepTimer = lifecycleScope
            ? lifecycleScope.interval(sleepTick, 1000, { label: 'Audiobook sleep timer', policy: 'keep' })
            : setInterval(sleepTick, 1000);
        updateSleepTimerDisplay();
    }

    function setSleepTimer() {
        state.sleepTimerValue = clampNumber(sleepTimerInput.value, 1, 240, 45);
        sleepTimerInput.value = String(state.sleepTimerValue);
        state.sleepRemaining = state.sleepTimerValue * 60;
        audioPlayer.volume = state.volume;
        updateSleepTimerDisplay();
        updatePresetButtons();
        if (state.files.length && !audioPlayer.paused) startSleepTimer({ resetRemaining: true });
        schedulePersistence(300);
    }

    function updateSleepTimerDisplay() {
        var remaining = Math.max(0, state.sleepRemaining || 0);
        sleepTimerDisplay.textContent = Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0');
    }

    function renderFileList() {
        fileListElement.innerHTML = '';
        if (!state.files.length) {
            var waitingMessage = getBackendWaitMessage();
            var empty = document.createElement('li');
            empty.className = waitingMessage ? 'empty is-waiting' : 'empty';
            empty.textContent = waitingMessage || 'No audio files imported yet.';
            fileListElement.appendChild(empty);
            if (playlistCount) {
                playlistCount.classList.toggle('is-waiting', !!waitingMessage);
                playlistCount.textContent = waitingMessage
                    ? ('Waiting for ' + getBackendLabel(backendWaitState.backend || state.backend) + '...')
                    : '0 files';
            }
            updatePlayPauseButton();
            return;
        }
        if (playlistCount) {
            playlistCount.classList.remove('is-waiting');
        }
        state.files.forEach(function (entry, index) {
            var item = document.createElement('li');
            item.tabIndex = 0;
            item.textContent = entry.name;
            item.className = index === state.currentIndex ? 'playlist-item is-playing' : 'playlist-item';
            item.addEventListener('click', function () {
                state.currentIndex = index;
                state.currentTime = 0;
                playSelectedFile();
            });
            item.addEventListener('keydown', function (event) {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    state.currentIndex = index;
                    state.currentTime = 0;
                    playSelectedFile();
                }
            });
            fileListElement.appendChild(item);
        });
        playlistCount.textContent = state.files.length + ' file' + (state.files.length === 1 ? '' : 's');
        highlightPlayingFile();
        updatePlayPauseButton();
    }

    function highlightPlayingFile() {
        Array.from(fileListElement.children).forEach(function (item, index) {
            if (item.classList.contains('empty')) return;
            item.className = index === state.currentIndex ? 'playlist-item is-playing' : 'playlist-item';
        });
    }

    function applyStateToInputs() {
        sleepTimerInput.value = String(state.sleepTimerValue);
        fadeTimeInput.value = String(state.fadeTimeValue);
        skipTimeInput.value = String(state.skipTime);
        audioPlayer.volume = state.volume;
        updateSleepTimerDisplay();
        updatePresetButtons();
        updatePlayPauseButton();
    }

    function refreshStorageUi() {
        var title = state.title || 'Audiobook Library';
        var fileCount = state.files.length + ' track' + (state.files.length === 1 ? '' : 's');
        if (backendWaitState.active && !state.files.length) {
            setSummaryStatus(title + ' - waiting for ' + getBackendLabel(backendWaitState.backend));
            if (saveBtn) saveBtn.disabled = !state.manifestPath;
        } else if (!state.backend || !state.manifestPath) {
            setSummaryStatus('No audio directory selected.');
            if (saveBtn) saveBtn.disabled = true;
        } else if (state.backend === 'local') {
            setSummaryStatus(title + ' - ' + fileCount + ' - ' + getBackendLabel(state.backend));
            if (saveBtn) saveBtn.disabled = true;
        } else {
            setSummaryStatus(title + ' - ' + fileCount + ' - ' + getBackendLabel(state.backend));
            if (saveBtn) saveBtn.disabled = false;
        }
        sdk.window.setTitle(APP_TITLE + (title ? ' - ' + title : '')).catch(noop);
        updatePlayPauseButton();
        updateMediaSession();
    }

    function updatePlayPauseButton() {
        if (!playPauseBtn) return;
        playPauseBtn.disabled = !state.files.length;
        playPauseBtn.textContent = state.files.length && audioPlayer && !audioPlayer.paused && hasAudioSource() ? 'Pause' : 'Play';
    }

    function updatePresetButtons() {
        syncPresetButtons(sleepPresetButtons, state.sleepTimerValue, 'data-sleep-preset');
        syncPresetButtons(skipPresetButtons, state.skipTime, 'data-skip-preset');
        updateSkipButtonLabels();
    }

    function syncPresetButtons(buttons, currentValue, attrName) {
        buttons.forEach(function (button) {
            var buttonValue = clampNumber(button.getAttribute(attrName), 1, 240, 0);
            var isActive = buttonValue === currentValue;
            button.classList.toggle('is-active', isActive);
            button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
    }

    function updateSkipButtonLabels() {
        if (skipBackwardBtn) skipBackwardBtn.textContent = '<< ' + state.skipTime + ' min';
        if (skipForwardBtn) skipForwardBtn.textContent = state.skipTime + ' min >>';
    }

    function handleAppPointerActivity() {
        if (!canResetSleepFromActivity()) return;
        var now = Date.now();
        if (now - lastSleepActivityResetAt < SLEEP_ACTIVITY_RESET_COOLDOWN_MS) return;
        lastSleepActivityResetAt = now;
        state.sleepRemaining = state.sleepTimerValue * 60;
        audioPlayer.volume = state.volume;
        updateSleepTimerDisplay();
        scheduleSessionOnly(300);
    }

    function canResetSleepFromActivity() {
        return !!sleepTimer && !!state.files.length && !!audioPlayer && hasAudioSource() && !audioPlayer.paused;
    }

    function setupMediaSession() {
        if (!navigator || !('mediaSession' in navigator)) return;
        try {
            navigator.mediaSession.setActionHandler('play', function () {
                if (!state.files.length) return;
                if (hasAudioSource()) {
                    audioPlayer.play().catch(handleError);
                    return;
                }
                playSelectedFile().catch(handleError);
            });
            navigator.mediaSession.setActionHandler('pause', function () {
                audioPlayer.pause();
            });
            navigator.mediaSession.setActionHandler('previoustrack', function () {
                skipBackward().catch(handleError);
            });
            navigator.mediaSession.setActionHandler('nexttrack', function () {
                skipForward().catch(handleError);
            });
            navigator.mediaSession.setActionHandler('seekbackward', function () {
                skipBackward().catch(handleError);
            });
            navigator.mediaSession.setActionHandler('seekforward', function () {
                skipForward().catch(handleError);
            });
            navigator.mediaSession.setActionHandler('stop', function () {
                audioPlayer.pause();
                audioPlayer.currentTime = 0;
                state.currentTime = 0;
                scheduleSessionOnly(300);
                updateMediaSessionPlaybackState();
                updateMediaSessionPositionState();
            });
        } catch (err) {
            console.warn('MediaSession setup failed:', err);
        }
        updateMediaSession();
    }

    function updateMediaSession() {
        if (!navigator || !('mediaSession' in navigator)) return;
        var current = state.files && state.files[state.currentIndex] ? state.files[state.currentIndex] : null;
        try {
            navigator.mediaSession.metadata = current ? new MediaMetadata({
                title: current.name || state.title || APP_TITLE,
                album: state.title || APP_TITLE,
                artist: APP_TITLE
            }) : null;
        } catch (err) {
            // Ignore metadata failures in older hosts.
        }
        updateMediaSessionPlaybackState();
        updateMediaSessionPositionState();
    }

    function updateMediaSessionPlaybackState() {
        if (!navigator || !('mediaSession' in navigator)) return;
        try {
            navigator.mediaSession.playbackState = audioPlayer && !audioPlayer.paused ? 'playing' : 'paused';
        } catch (err) {
            // Ignore unsupported playbackState writes.
        }
    }

    function updateMediaSessionPositionState() {
        if (!navigator || !('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') {
            return;
        }
        try {
            var duration = Number(audioPlayer && audioPlayer.duration);
            if (!isFinite(duration) || duration <= 0) return;
            navigator.mediaSession.setPositionState({
                duration: duration,
                playbackRate: Number(audioPlayer && audioPlayer.playbackRate) || 1,
                position: clampNumber(audioPlayer && audioPlayer.currentTime, 0, duration, 0)
            });
        } catch (err) {
            // Ignore unsupported position-state writes.
        }
    }

    function refreshServerAvailability() {
        var available = hasServerDialogs() && !!getServerFiles();
        if (openServerBtn) openServerBtn.disabled = !available;
        if (saveAsServerBtn) saveAsServerBtn.disabled = !available;
    }

    function normalizeImportedFiles(files) {
        return files.filter(function (file) {
            return file && (String(file.type || '').indexOf('audio/') === 0 || AUDIO_NAME_RE.test(file.name || ''));
        }).sort(function (a, b) {
            return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' });
        });
    }

    function detectImportedTitle(files) {
        if (!files || !files.length) return '';
        var first = files[0];
        var relative = String((first && first.webkitRelativePath) || '').replace(/\\/g, '/');
        if (relative && relative.indexOf('/') !== -1) {
            return relative.split('/')[0] || 'Audiobook Library';
        }
        return 'Audiobook Library';
    }

    function makeImportedEntryPath(file) {
        var relative = String((file && file.webkitRelativePath) || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (relative) return relative;
        return String((file && file.name) || 'track');
    }

    function normalizeFileEntries(entries) {
        return (entries || []).map(function (entry) {
            return {
                name: String(entry.name || getFileName(entry.path || 'track')),
                path: normalizePath(entry.path || ''),
                mimeType: entry.mimeType || guessMimeType(entry.name || entry.path || ''),
                size: clampNumber(entry.size, 0, Number.MAX_SAFE_INTEGER, 0)
            };
        }).filter(function (entry) {
            return !!entry.path;
        }).sort(compareFileEntries);
    }

    function compareFileEntries(a, b) {
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    }

    function buildManifestText() {
        return JSON.stringify({
            version: 1,
            title: state.title,
            mediaDir: state.mediaDir,
            files: state.files,
            currentIndex: state.currentIndex,
            currentTime: audioPlayer.currentTime || state.currentTime || 0,
            sleepRemaining: state.sleepRemaining,
            sleepTimerValue: state.sleepTimerValue,
            fadeTimeValue: state.fadeTimeValue,
            volume: audioPlayer.volume,
            skipTime: state.skipTime
        }, null, 2);
    }

    function schedulePersistence(delay) {
        dirty = true;
        refreshStorageUi();
        scheduleSessionPersist(delay || 500);
        scheduleManifestPersist(delay || 500);
    }

    function scheduleSessionOnly(delay) {
        scheduleSessionPersist(delay || 500);
    }

    function scheduleSessionPersist(delay) {
        clearTimeout(sessionTimer);
        sessionTimer = setTimeout(function () {
            persistSessionNow().catch(noop);
        }, delay || 500);
    }

    function scheduleManifestPersist(delay) {
        if ((state.backend !== 'vfs' && state.backend !== 'server') || !state.manifestPath) return;
        clearTimeout(manifestTimer);
        manifestTimer = setTimeout(function () {
            saveLibraryNow(false).catch(handleError);
        }, delay || 700);
    }

    function flushPendingPersistence() {
        clearTimeout(sessionTimer);
        clearTimeout(manifestTimer);
        persistSessionNow().catch(noop);
        if ((state.backend === 'vfs' || state.backend === 'server') && state.manifestPath) {
            saveLibraryNow(false).catch(noop);
        }
    }

    function persistSessionNow() {
        var snapshot = {
            title: state.title,
            backend: state.backend,
            manifestPath: state.manifestPath,
            mediaDir: state.mediaDir,
            currentIndex: state.currentIndex,
            currentTime: audioPlayer.currentTime || state.currentTime || 0,
            sleepRemaining: state.sleepRemaining,
            sleepTimerValue: state.sleepTimerValue,
            fadeTimeValue: state.fadeTimeValue,
            volume: audioPlayer.volume,
            skipTime: state.skipTime
        };
        if (!snapshot.backend || !snapshot.manifestPath) return sdk.storage.remove(SESSION_KEY).catch(noop);
        return sdk.storage.set(SESSION_KEY, snapshot);
    }

    function buildSessionSnapshot() {
        return {
            title: state.title,
            backend: state.backend,
            manifestPath: state.manifestPath,
            mediaDir: state.mediaDir,
            currentIndex: state.currentIndex,
            currentTime: audioPlayer.currentTime || state.currentTime || 0,
            sleepRemaining: state.sleepRemaining,
            sleepTimerValue: state.sleepTimerValue,
            fadeTimeValue: state.fadeTimeValue,
            volume: audioPlayer.volume,
            skipTime: state.skipTime
        };
    }

    function resetEmptyLibraryRetryState() {
        clearTimeout(emptyLibraryRetryTimer);
        emptyLibraryRetryTimer = null;
        emptyLibraryRetryAttempts = 0;
    }

    function scheduleEmptyLibraryRetry(reason) {
        if ((state.backend !== 'vfs' && state.backend !== 'server') || !state.mediaDir || state.files.length) {
            if (state.files.length) resetEmptyLibraryRetryState();
            return;
        }
        if (emptyLibraryRetryAttempts >= MAX_EMPTY_LIBRARY_RETRY_ATTEMPTS) return;
        clearTimeout(emptyLibraryRetryTimer);
        var delay = 500 * (emptyLibraryRetryAttempts + 1);
        emptyLibraryRetryTimer = setTimeout(function () {
            emptyLibraryRetryTimer = null;
            retryEmptyLibraryLoad(reason).catch(noop);
        }, delay);
    }

    async function retryEmptyLibraryLoad(reason) {
        if ((state.backend !== 'vfs' && state.backend !== 'server') || !state.mediaDir || state.files.length) {
            if (state.files.length) resetEmptyLibraryRetryState();
            return false;
        }
        if (emptyLibraryRetryAttempts >= MAX_EMPTY_LIBRARY_RETRY_ATTEMPTS) return false;
        emptyLibraryRetryAttempts += 1;
        try {
            await awaitStorageReadyIfNeeded(state.backend, { timeoutMs: 2500, showStatus: true });
            await loadBackendDirectory(state.backend, state.mediaDir, buildSessionSnapshot());
            if (state.files.length) {
                resetEmptyLibraryRetryState();
                return true;
            }
        } catch (err) {
            // best-effort only
        }
        if (emptyLibraryRetryAttempts < MAX_EMPTY_LIBRARY_RETRY_ATTEMPTS) {
            scheduleEmptyLibraryRetry(reason || 'retry');
        }
        return false;
    }

    async function awaitStorageReadyIfNeeded(backend, options) {
        var normalizedBackend = normalizeDialogBackend(backend);
        if (normalizedBackend !== 'vfs' && normalizedBackend !== 'server') return true;
        if (!sdk.system) return false;
        var label = getBackendLabel(normalizedBackend);
        setBackendWaitState(
            normalizedBackend,
            'Waiting for ' + label + ' to finish starting. This can take a few seconds after startup. The library will load automatically.'
        );
        renderFileList();
        if (!options || options.showStatus !== false) {
            setSummaryStatus('Waiting for ' + label + ' backend to finish starting...');
        }
        try {
            var waitForBackendReady =
                typeof sdk.system.waitForBackendReady === 'function'
                    ? sdk.system.waitForBackendReady.bind(sdk.system)
                    : (typeof sdk.system.waitForStorageReady === 'function'
                        ? sdk.system.waitForStorageReady.bind(sdk.system)
                        : null);
            if (!waitForBackendReady) return false;
            var status = await waitForBackendReady({
                backend: normalizedBackend,
                timeoutMs: Number(options && options.timeoutMs) || 8000
            });
            return !!(status && status.ready);
        } catch (err) {
            return false;
        }
    }

    function enqueueManifestSave(work) {
        manifestSaveChain = manifestSaveChain.catch(noop).then(work);
        return manifestSaveChain;
    }

    async function copyFilesToBackend(files, fromBackend, toBackend, targetDir) {
        await ensureDir(toBackend, targetDir);
        var output = [];
        for (var i = 0; i < files.length; i++) {
            var entry = files[i];
            var fileName = getFileName(entry.path || entry.name);
            var targetPath = joinPath(targetDir, fileName);
            if (fromBackend === 'vfs') {
                var payload = await readBinaryBase64FromVfs(entry.path);
                await writeBinaryBase64(toBackend, targetPath, payload.base64, payload.mimeType || entry.mimeType || guessMimeType(fileName));
            } else {
                var serverPayload = await readBinaryBlobFromServer(entry.path);
                if (toBackend === 'vfs') {
                    await writeBinaryArrayBufferToVfs(targetPath, await serverPayload.blob.arrayBuffer(), serverPayload.mimeType || entry.mimeType || guessMimeType(fileName));
                } else {
                    await writeServerBlob(targetPath, serverPayload.blob, serverPayload.mimeType || entry.mimeType || guessMimeType(fileName));
                }
            }
            output.push({
                name: entry.name,
                path: targetPath,
                mimeType: (fromBackend === 'vfs'
                    ? payload.mimeType
                    : serverPayload.mimeType) || entry.mimeType || guessMimeType(fileName),
                size: entry.size || 0
            });
        }
        return output.sort(compareFileEntries);
    }

    async function readTextFromVfs(path) {
        var response = await sdk._send('coc-app-vfs-read', { path: path }, 300000);
        return decodeBase64Text(response.content || response.data || '');
    }

    async function writeTextToVfs(path, text) {
        await ensureDir('vfs', getDirName(path));
        await sdk.vfs.write(path, text, { mimeType: 'application/json' });
    }

    async function readBinaryBase64FromVfs(path, maxBytes) {
        var payload = { path: path };
        if (Number(maxBytes) > 0) payload.maxBytes = Math.floor(Number(maxBytes));
        var response = await sdk._send('coc-app-vfs-read', payload, 300000);
        return {
            base64: response.content || response.data || '',
            mimeType: response.metadata && response.metadata.mimeType ? response.metadata.mimeType : ''
        };
    }

    async function writeBinaryArrayBufferToVfs(path, arrayBuffer, mimeType) {
        await ensureDir('vfs', getDirName(path));
        await sdk.vfs.write(path, arrayBuffer, { mimeType: mimeType || 'application/octet-stream' });
    }

    async function writeBinaryBase64ToVfs(path, base64, mimeType) {
        await ensureDir('vfs', getDirName(path));
        await sdk._send('coc-app-vfs-write', {
            path: path,
            content: base64,
            encoding: 'base64',
            mimeType: mimeType || 'application/octet-stream'
        }, 300000);
    }

    function getLinkedHomePlaybackUrl(path) {
        try {
            var manager = window.parent && window.parent.userManager;
            if (!manager || !playbackSource || typeof playbackSource.linkedHomePath !== 'function') return '';
            var relative = playbackSource.linkedHomePath(path, manager.getEffectiveIdentity(), function (vfsPath) {
                return manager.resolveHomeRemoteStoragePath(vfsPath);
            });
            return relative ? getDirectServerPlaybackUrl(relative) : '';
        } catch (err) {
            return '';
        }
    }

    async function hasAudioByteRange(url) {
        if (!url || /^blob:/i.test(url)) return false;
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, 5000);
        try {
            var source = new URL(url, location.href);
            if (source.origin !== location.origin) return false;
            var response = await fetch(source.href, {
                credentials: 'same-origin',
                cache: 'no-store',
                headers: { Range: 'bytes=0-0' },
                signal: controller.signal
            });
            if (response.body) void response.body.cancel().catch(function () {});
            return response.status === 206 &&
                /^bytes 0-0\/[1-9]\d*$/i.test(response.headers.get('Content-Range') || '') &&
                /^(?:audio\/|application\/(?:octet-stream|ogg)|video\/(?:mp4|webm|x-matroska))/i.test(
                    response.headers.get('Content-Type') || ''
                );
        } catch (err) {
            return false;
        } finally {
            clearTimeout(timer);
        }
    }

    async function getDirectVfsPlaybackUrl(path) {
        // Main can list a linked server user's files under a different local name.
        var linkedUrl = getLinkedHomePlaybackUrl(path);
        if (linkedUrl && await hasAudioByteRange(linkedUrl)) return linkedUrl;
        try {
            var response = await sdk._send('coc-app-vfs-getSource', {
                path: path,
                streamingOnly: true
            }, 300000);
            if (response && response.source && response.source.url) {
                var sourceUrl = String(response.source.url);
                if (/^blob:/i.test(sourceUrl)) {
                    throw new Error('Vellum Storage returned an in-memory source instead of a streaming URL.');
                }
                if (await hasAudioByteRange(sourceUrl)) return sourceUrl;
            }
        } catch (err) {
            throw createPlaybackError(
                'stream-unavailable',
                'Vellum Storage could not provide a streaming URL: ' + getErrorMessage(err),
                err
            );
        }
        throw createPlaybackError(
            'stream-unavailable',
            'This audio file in Main is unavailable on this device or the linked server. Select the folder on Remote or This Device where the file is stored.'
        );
    }

    function getDirectServerPlaybackUrl(path) {
        try {
            var serverFiles = requireServerFiles();
            if (serverFiles && typeof serverFiles.getDownloadUrl === 'function') {
                return String(serverFiles.getDownloadUrl(path, { raw: true, view: true }) || '');
            }
        } catch (err) {
            // Fallback to blob loading below.
        }
        return '';
    }

    async function readTextFromServer(path) {
        var result = await requireServerFiles().downloadFile(path);
        return decodeBase64Text(result.content || '');
    }

    async function writeTextToServer(path, text) {
        await ensureDir('server', getDirName(path));
        await requireServerFiles().uploadFile(getFileName(path), textToBase64(text), getDirName(path));
    }

    async function readBinaryBase64FromServer(path) {
        var result = await requireServerFiles().downloadFile(path);
        return {
            base64: result.content || '',
            mimeType: result.mimeType || guessMimeType(path)
        };
    }

    async function readBinaryBlobFromServer(path, maxBytes) {
        var result = await requireServerFiles().downloadFile(path, {
            responseType: 'blob',
            forceHttp: true,
            maxBytes: Math.max(1, Math.floor(Number(maxBytes) || 0))
        });
        var blob = result && result.blob instanceof Blob ? result.blob : new Blob([result && result.blob ? result.blob : []], {
            type: guessMimeType(path)
        });
        return {
            blob: blob,
            mimeType: blob.type || guessMimeType(path)
        };
    }

    async function writeServerBlob(path, blob, mimeType) {
        await ensureDir('server', getDirName(path));
        var payload = blob;
        if (blob && typeof blob.arrayBuffer === 'function') {
            payload = await blob.arrayBuffer();
        }
        if (payload instanceof Uint8Array) {
            payload = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
        }
        await requireServerFiles().uploadFile(getFileName(path), payload, getDirName(path));
    }

    async function writeBinaryBase64ToServer(path, base64, mimeType) {
        await ensureDir('server', getDirName(path));
        await requireServerFiles().uploadFile(
            getFileName(path),
            base64ToBytes(base64).buffer,
            getDirName(path)
        );
    }

    function writeBinaryBase64(backend, path, base64, mimeType) {
        return backend === 'vfs'
            ? writeBinaryBase64ToVfs(path, base64, mimeType)
            : writeBinaryBase64ToServer(path, base64, mimeType);
    }

    async function ensureDir(backend, dirPath) {
        var normalized = normalizePath(dirPath);
        if (!normalized) return;
        var parts = normalized.split('/').filter(Boolean);
        var cursor = '';
        for (var i = 0; i < parts.length; i++) {
            cursor = cursor ? cursor + '/' + parts[i] : parts[i];
            try {
                if (backend === 'vfs') await sdk.vfs.mkdir(cursor);
                else await requireServerFiles().mkdir(cursor);
            } catch (err) {
                // Ignore already-existing directories.
            }
        }
    }

    function requireServerFiles() {
        var bridge = getServerFiles();
        if (!bridge) throw new Error('Server storage is unavailable in this host.');
        return bridge;
    }

    function getServerFiles() {
        try {
            if (window.serverFiles) return window.serverFiles;
            if (window.parent && window.parent !== window && window.parent.serverFiles) return window.parent.serverFiles;
        } catch (err) {
            return null;
        }
        return null;
    }

    function hasServerDialogs() {
        try {
            if (typeof window.showServerOpenDialog === 'function' &&
                typeof window.showServerSaveDialog === 'function') {
                return true;
            }
            return !!(hasSdkBridge && sdk.fileDialog &&
                typeof sdk.fileDialog.openFromServer === 'function' &&
                typeof sdk.fileDialog.saveToServer === 'function');
        } catch (err) {
            return false;
        }
    }

    function openServerDialog(options) {
        if (typeof window.showServerOpenDialog === 'function') {
            return window.showServerOpenDialog(options || {});
        }
        if (hasSdkBridge && sdk.fileDialog && typeof sdk.fileDialog.openFromServer === 'function') {
            return sdk.fileDialog.openFromServer(options || {});
        }
        return Promise.reject(new Error('Server open dialog unavailable.'));
    }

    function saveServerDialog(defaultFilename, content, options) {
        if (typeof window.showServerSaveDialog === 'function') {
            return window.showServerSaveDialog(defaultFilename, content, options || {});
        }
        if (hasSdkBridge && sdk.fileDialog && typeof sdk.fileDialog.saveToServer === 'function') {
            return sdk.fileDialog.saveToServer(content, defaultFilename, options || {});
        }
        return Promise.reject(new Error('Server save dialog unavailable.'));
    }

    function createObjectUrlFromBase64(base64Content, mimeType) {
        return URL.createObjectURL(new Blob([base64ToBytes(base64Content)], { type: mimeType || 'application/octet-stream' }));
    }

    function cleanupObjectUrl() {
        if (currentObjectUrl) {
            URL.revokeObjectURL(currentObjectUrl);
            currentObjectUrl = '';
        }
    }

    function getAudioSourceUrl() {
        if (!audioPlayer) return '';
        if (playbackSource && typeof playbackSource.sourceUrl === 'function') {
            return playbackSource.sourceUrl(audioPlayer);
        }
        return String(audioPlayer.currentSrc || audioPlayer.src || '').trim();
    }

    function hasAudioSource() {
        return !!getAudioSourceUrl();
    }

    function clearAudioSource() {
        if (!audioPlayer) return;
        if (playbackSource && typeof playbackSource.clear === 'function') {
            playbackSource.clear(audioPlayer);
            return;
        }
        while (audioPlayer.firstChild) audioPlayer.removeChild(audioPlayer.firstChild);
        audioPlayer.removeAttribute('src');
        audioPlayer.load();
    }

    function decodeBase64Text(base64Content) {
        if (!base64Content) return '';
        return new TextDecoder('utf-8').decode(base64ToBytes(base64Content));
    }

    function textToBase64(text) {
        return btoa(unescape(encodeURIComponent(String(text || ''))));
    }

    async function listAudioDirectoryEntries(backend, rootDir) {
        var results = [];
        await walkAudioDirectory(backend, normalizePath(rootDir), results);
        return results.sort(compareFileEntries);
    }

    async function listAudioDirectoryEntriesWithFallback(backend, rootDir, fallbackEntries) {
        var entries = [];
        var normalizedFallback = normalizeFileEntries(fallbackEntries || []);
        var attempts = (backend === 'vfs' || backend === 'server') ? 3 : 1;
        for (var attempt = 0; attempt < attempts; attempt++) {
            entries = await listAudioDirectoryEntries(backend, rootDir);
            if (entries.length) return entries;
            if (attempt < attempts - 1) {
                await waitFor(350 * (attempt + 1));
            }
        }
        return normalizedFallback.length ? normalizedFallback : entries;
    }

    async function walkAudioDirectory(backend, dirPath, output) {
        var entries = backend === 'vfs'
            ? await sdk.vfs.list(dirPath || '')
            : await requireServerFiles().listDir(dirPath || '');
        for (var i = 0; i < (entries || []).length; i++) {
            var entry = entries[i];
            var rawName = entry && entry.name ? String(entry.name) : '';
            var isDir = backend === 'vfs'
                ? !!entry.isDir
                : /\/$/.test(rawName);
            var cleanName = isDir ? rawName.replace(/\/$/, '') : rawName;
            if (!cleanName) continue;
            var fullPath = resolveEntryStoragePath(entry, backend, dirPath, cleanName);
            if (isDir) {
                await walkAudioDirectory(backend, fullPath, output);
                continue;
            }
            if (!AUDIO_NAME_RE.test(cleanName) || cleanName === DIRECTORY_STATE_FILE) continue;
            output.push({
                name: cleanName,
                path: fullPath,
                mimeType: guessMimeType(cleanName),
                size: entry && entry.size ? entry.size : 0
            });
        }
    }

    function getDirectoryStatePath(dirPath) {
        return joinPath(dirPath, DIRECTORY_STATE_FILE);
    }

    function isDirectoryStatePath(path) {
        return getFileName(path) === DIRECTORY_STATE_FILE;
    }

    function deriveTitleFromDirectory(dirPath) {
        var normalized = normalizePath(dirPath);
        return getFileName(normalized) || 'Audiobook Library';
    }

    function base64ToBytes(base64Content) {
        var normalized = String(base64Content || '').replace(/\s+/g, '');
        var binary = atob(normalized);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }

    function normalizePath(path) {
        return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/').replace(/\/$/, '');
    }

    function waitFor(ms) {
        return new Promise(function (resolve) {
            setTimeout(resolve, Math.max(0, Number(ms) || 0));
        });
    }

    function joinPath(dir, fileName) {
        var left = normalizePath(dir);
        var right = String(fileName || '').replace(/^\/+/, '');
        return left ? left + '/' + right : right;
    }

    function getDirName(path) {
        var normalized = normalizePath(path);
        var index = normalized.lastIndexOf('/');
        return index === -1 ? '' : normalized.substring(0, index);
    }

    function getFileName(path) {
        var normalized = normalizePath(path);
        var index = normalized.lastIndexOf('/');
        return index === -1 ? normalized : normalized.substring(index + 1);
    }

    function deriveMediaDir(manifestPath) {
        var fileName = getFileName(manifestPath);
        var dirName = getDirName(manifestPath);
        var stem = fileName.replace(/\.json$/i, '').replace(/[^a-z0-9._-]+/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'book';
        return joinPath(dirName, stem + '_media');
    }

    function normalizeDialogBackend(backend) {
        var normalized = String(backend || '').trim().toLowerCase();
        if (normalized === 'home') return 'vfs';
        if (normalized === 'download') return 'file';
        return normalized;
    }

    function resolveStorageLocationPath(result, backend) {
        var normalizedBackend = normalizeDialogBackend(backend || (result && (result.source || result.backend)) || '');
        var directBackendPath = normalizePath(result && result.backendPath);
        if (directBackendPath) return directBackendPath;
        if (normalizedBackend === 'vfs' || normalizedBackend === 'server') {
            var directPath = normalizePath(result && result.path);
            if (directPath && directPath.indexOf(':/') === -1) return directPath;
        }
        return normalizePath((result && (result.path || result.canonicalPath || result.displayPath)) || '');
    }

    function resolveEntryStoragePath(entry, backend, dirPath, cleanName) {
        var normalizedBackend = normalizeDialogBackend(backend);
        var backendPath = normalizePath(entry && entry.backendPath);
        if (backendPath) return backendPath;
        if (normalizedBackend === 'vfs' || normalizedBackend === 'server') {
            var directPath = normalizePath(entry && entry.path);
            if (directPath && directPath.indexOf(':/') === -1) return directPath;
        }
        return joinPath(dirPath, cleanName);
    }

    function getBackendLabel(backend) {
        var normalized = normalizeDialogBackend(backend);
        if (normalized === 'vfs') return 'HOME';
        if (normalized === 'server') return 'SERVER';
        if (normalized === 'local' || normalized === 'file') return 'THIS DEVICE';
        return String(normalized || '').toUpperCase();
    }

    function makeSafeFilename(name) {
        var value = String(name || 'untitled-book').trim().toLowerCase();
        value = value.replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
        return value || 'untitled-book';
    }

    function guessMimeType(fileName) {
        var match = String(fileName || '').toLowerCase().match(/\.([a-z0-9]+)$/);
        return match && MIME_BY_EXTENSION[match[1]] ? MIME_BY_EXTENSION[match[1]] : 'application/octet-stream';
    }

    function clampNumber(value, min, max, fallback) {
        var number = Number(value);
        if (!isFinite(number)) return fallback;
        if (number < min) return min;
        if (number > max) return max;
        return number;
    }

    function applyVisibleStatus() {
        syncBackendWaitUi();
        libraryStatus.textContent = statusNoticeMessage || statusSummaryMessage;
        libraryStatus.classList.toggle('is-error', statusNoticeKind === 'error');
    }

    function setSummaryStatus(message) {
        statusSummaryMessage = String(message || '');
        applyVisibleStatus();
    }

    function setNoticeStatus(message, kind) {
        statusNoticeMessage = String(message || '');
        statusNoticeKind = statusNoticeMessage ? String(kind || '') : '';
        applyVisibleStatus();
    }

    function clearNoticeStatus() {
        if (!statusNoticeMessage) return;
        statusNoticeMessage = '';
        statusNoticeKind = '';
        applyVisibleStatus();
    }

    function setBackendWaitState(backend, message) {
        var normalizedBackend = normalizeDialogBackend(backend);
        backendWaitState.active = normalizedBackend === 'vfs' || normalizedBackend === 'server';
        backendWaitState.backend = backendWaitState.active ? normalizedBackend : '';
        backendWaitState.message = backendWaitState.active ? String(message || '') : '';
        syncBackendWaitUi();
    }

    function clearBackendWaitState() {
        if (!backendWaitState.active && !backendWaitState.backend && !backendWaitState.message) return;
        backendWaitState.active = false;
        backendWaitState.backend = '';
        backendWaitState.message = '';
        syncBackendWaitUi();
    }

    function getBackendWaitMessage() {
        if (!backendWaitState.active) return '';
        if (backendWaitState.message) return backendWaitState.message;
        return 'Waiting for ' + getBackendLabel(backendWaitState.backend) + ' to finish starting. The library will load automatically.';
    }

    function syncBackendWaitUi() {
        if (document.body) {
            document.body.classList.toggle('is-backend-waiting', !!backendWaitState.active);
        }
        if (libraryStatus) {
            libraryStatus.classList.toggle('is-waiting', !!backendWaitState.active);
        }
        if (playlistCount) {
            playlistCount.classList.toggle('is-waiting', !!backendWaitState.active && !state.files.length);
        }
    }

    function setStatus(message) {
        setNoticeStatus(message);
    }

    function toast(message) {
        setStatus(message);
        if (sdk && typeof sdk.toast === 'function') sdk.toast(message);
    }

    function handleError(err) {
        var message = err && err.message ? err.message : String(err || 'Unknown error');
        setNoticeStatus(message, 'error');
        if (sdk && typeof sdk.toast === 'function') sdk.toast(message);
        console.error(err);
    }

    function showFatalError(err) {
        var message = err && err.message ? err.message : String(err || 'Unknown error');
        console.error(err);
        if (libraryStatus) {
            libraryStatus.textContent = 'Startup failed: ' + message;
        }
        if (document.body) {
            document.body.insertAdjacentHTML(
                'afterbegin',
                '<div style="margin:12px;padding:12px;border:1px solid #b64f4f;background:#2d1515;color:#ffd7d7;font:14px Segoe UI,Tahoma,sans-serif;">' +
                '<strong>Audiobook Player for Vellum could not start.</strong><br>' +
                escapeHtml(message) +
                '</div>'
            );
        }
    }

    function createFallbackSdk() {
        var storagePrefix = APP_ID + ':';
        function localGet(key) {
            try {
                var raw = window.localStorage ? window.localStorage.getItem(storagePrefix + key) : null;
                return raw == null ? null : JSON.parse(raw);
            } catch (err) {
                return null;
            }
        }
        function localSet(key, value) {
            try {
                if (window.localStorage) window.localStorage.setItem(storagePrefix + key, JSON.stringify(value));
            } catch (err) {
                // Ignore local fallback storage failures.
            }
            return Promise.resolve(true);
        }
        function unsupported(message) {
            return Promise.reject(new Error(message));
        }
        return {
            storage: {
                get: function (key) { return Promise.resolve(localGet(key)); },
                set: function (key, value) { return localSet(key, value); },
                remove: function (key) {
                    try {
                        if (window.localStorage) window.localStorage.removeItem(storagePrefix + key);
                    } catch (err) {
                        // Ignore local fallback storage failures.
                    }
                    return Promise.resolve(true);
                }
            },
            window: {
                setTitle: function (title) {
                    document.title = title || APP_TITLE;
                    return Promise.resolve(true);
                }
            },
            on: noop,
            toast: noop,
            fileDialog: {
                openFromVfs: function () { return unsupported('Host VFS dialog unavailable.'); },
                saveToVfs: function () { return unsupported('Host VFS dialog unavailable.'); },
                openFromServer: function () { return unsupported('Host server dialog unavailable.'); },
                saveToServer: function () { return unsupported('Host server dialog unavailable.'); }
            },
            vfs: {
                write: function () { return unsupported('Host VFS unavailable.'); },
                mkdir: function () { return unsupported('Host VFS unavailable.'); }
            },
            _send: function () { return unsupported('Host bridge unavailable.'); }
        };
    }

    function escapeHtml(value) {
        return String(value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function noop() {}

})();
