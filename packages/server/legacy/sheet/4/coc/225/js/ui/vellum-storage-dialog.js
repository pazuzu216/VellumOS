(function() {
    'use strict';

    function formatVellumStorageError(err) {
        if (err && typeof err.message === 'string' && err.message.trim()) return err.message.trim();
        if (err && typeof err.code === 'string' && err.code.trim()) return err.code.trim();
        if (typeof err === 'string' && err.trim()) return err.trim();
        try {
            var json = JSON.stringify(err);
            if (json && json !== '{}' && json !== 'null') return json;
        } catch (e) {}
        try {
            var text = String(err || '').trim();
            if (text && text !== '[object Object]') return text;
        } catch (e2) {}
        return 'Unknown error';
    }

    async function ensureRawParentChainForPath(fullPath) {
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.mkdir !== 'function') return false;
        var normalized = String(fullPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!normalized) return false;
        var parts = normalized.split('/').filter(Boolean);
        if (parts.length < 2) return true;
        var current = '';
        for (var i = 0; i < parts.length - 1; i += 1) {
            current = current ? (current + '/' + parts[i]) : parts[i];
            try {
                await raw.mkdir(current, 'file-dialog');
            } catch (e) {
                // ignore existing
            }
        }
        return true;
    }

    function showVellumStorageDebugAlert(phase, mount, extra) {
        return;
    }

    function stripStackedJsonCompressionExtensions(filename) {
        return String(filename || '').trim().replace(/(\.(json|br|gz))+$/gi, '').trim();
    }

    function normalizeJsonServerSaveFilename(filename, compress) {
        var baseName = stripStackedJsonCompressionExtensions(filename) || 'file';
        return baseName + (compress ? '.json.br' : '.json');
    }

    function createVellumStorageBrowser(opts) {
        opts = opts || {};
        var mode = String(opts.mode || 'open').toLowerCase();
        var isSave = mode === 'save';
        var isDirectory = mode === 'directory';
        var mounts = Array.isArray(opts.mounts) ? opts.mounts.filter(Boolean) : [];
        if (!mounts.length) {
            throw new Error('No Vellum Storage mounts available.');
        }

        var dialogTitle = String(opts.title || (isSave ? 'Save As' : (isDirectory ? 'Select Folder' : 'Open'))).trim();
        var mountSelectionKey = String(opts.mountSelectionKey || 'coc_vellum_storage_last_mount');
        var currentMountId = '';
        var initialMountId = normalizeStorageChoiceId(opts.initialMountId);
        var savedMountId = normalizeStorageChoiceId(appStorage.getItem(mountSelectionKey));

        if (initialMountId && mounts.some(function(mount) { return mount.id === initialMountId; })) {
            currentMountId = initialMountId;
        } else if (savedMountId && mounts.some(function(mount) { return mount.id === savedMountId; })) {
            currentMountId = savedMountId;
        } else {
            currentMountId = mounts[0].id;
        }

        var stateByMount = {};
        mounts.forEach(function(mount) {
            stateByMount[mount.id] = {
                currentPath: clampDialogPathToRoot(appStorage.getItem(mount.storageKey) || mount.defaultPath || '', mount.rootPath || ''),
                entries: [],
                dirCache: {},
                navigating: false
            };
        });

        var overlay = document.createElement('div');
        overlay.className = 'custom-dialog-overlay';

        var dialog = document.createElement('div');
        dialog.className = 'server-file-dialog vellum-storage-dialog';

        var toolbarExtra = isSave
            ? '<button class="server-file-btn-newdir" title="Create new folder">\uD83D\uDCC1 New Folder</button>'
            : '';
        var compressRow = !isDirectory && isSave && !opts.noCompress
            ? '<div class="server-file-compress-row" style="display:none;"><label><input type="checkbox" class="server-file-compress-check" checked> Compress file (Brotli)</label></div>'
            : '';
        var nameRow = isDirectory
            ? ''
            : '<div class="server-file-name-row">' +
                '<label>File name:</label>' +
                '<input type="text" class="server-file-name-input" value="' + escapeHtml(opts.defaultFilename || '') + '" placeholder="' + escapeHtml(isSave ? '' : 'Select a file...') + '">' +
            '</div>';

        dialog.innerHTML = '<div class="server-file-titlebar">' +
                '<span>' + escapeHtml(dialogTitle) + '</span>' +
                '<button class="server-file-titlebar-close" title="Close">&times;</button>' +
            '</div>' +
            '<div class="vellum-storage-layout">' +
                '<div class="vellum-storage-sidebar">' +
                    '<div class="vellum-storage-sidebar-title">Vellum Storage</div>' +
                    '<div class="vellum-storage-mounts"></div>' +
                '</div>' +
                '<div class="vellum-storage-main">' +
                    '<div class="server-file-location">' +
                        '<label>' + escapeHtml(isSave ? 'Save in:' : (isDirectory ? 'Select from:' : 'Look in:')) + '</label>' +
                        '<input type="text" class="server-file-location-path" value="" readonly>' +
                    '</div>' +
                    '<div class="server-file-toolbar">' +
                        '<button class="server-file-btn-up" title="Up one level">\u2B06 Up</button>' +
                        toolbarExtra +
                    '</div>' +
                    '<div class="server-file-listing">' +
                        '<div class="server-file-header">' +
                            '<span class="server-file-col-icon"></span>' +
                            '<span class="server-file-col-name">Name</span>' +
                            '<span class="server-file-col-size">Size</span>' +
                            '<span class="server-file-col-date">Modified</span>' +
                        '</div>' +
                        '<div class="server-file-entries"></div>' +
                    '</div>' +
                    nameRow +
                    compressRow +
                    '<div class="server-file-buttons">' +
                        '<button class="server-file-btn server-file-btn-primary server-file-btn-action">' + escapeHtml(isDirectory ? 'Select' : (isSave ? 'Save' : 'Open')) + '</button>' +
                        '<button class="server-file-btn server-file-btn-cancel">Cancel</button>' +
                    '</div>' +
                    '<div class="server-file-quota"' + (isSave ? '' : ' style="display:none;"') + '></div>' +
                '</div>' +
            '</div>';

        overlay.appendChild(dialog);
        var titlebar = dialog.querySelector('.server-file-titlebar');
        if (titlebar) makeDialogDraggable(titlebar, dialog);

        var mountsContainer = dialog.querySelector('.vellum-storage-mounts');
        var locationInput = dialog.querySelector('.server-file-location-path');
        var entriesContainer = dialog.querySelector('.server-file-entries');
        var filenameInput = dialog.querySelector('.server-file-name-input');
        var actionBtn = dialog.querySelector('.server-file-btn-action');
        var cancelBtn = dialog.querySelector('.server-file-btn-cancel');
        var closeBtn = dialog.querySelector('.server-file-titlebar-close');
        var compressRowEl = dialog.querySelector('.server-file-compress-row');
        var compressCheck = dialog.querySelector('.server-file-compress-check');
        var upBtn = dialog.querySelector('.server-file-btn-up');
        var newDirBtn = dialog.querySelector('.server-file-btn-newdir');
        var quotaDiv = dialog.querySelector('.server-file-quota');
        var quotaRequestId = 0;

        function getMountConfig(mountId) {
            return mounts.find(function(mount) { return mount.id === mountId; }) || mounts[0];
        }

        function getCurrentMount() {
            return getMountConfig(currentMountId);
        }

        function getCurrentState() {
            return stateByMount[currentMountId];
        }

        function saveCurrentPathPreference() {
            var mount = getCurrentMount();
            var state = getCurrentState();
            if (!mount || !state) return;
            appStorage.setItem(mount.storageKey, state.currentPath || '');
            appStorage.setItem(mountSelectionKey, mount.id);
        }

        function renderMounts() {
            mountsContainer.innerHTML = '';
            mounts.forEach(function(mount) {
                var button = document.createElement('button');
                button.type = 'button';
                button.className = 'vellum-storage-mount-btn' + (mount.id === currentMountId ? ' active' : '');
                button.setAttribute('data-mount-id', mount.id);
                button.innerHTML = '<span class="vellum-storage-mount-icon">' + escapeHtml(mount.icon || '\uD83D\uDCC1') + '</span>' +
                    '<span class="vellum-storage-mount-label">' + escapeHtml(mount.label) + '</span>';
                button.addEventListener('click', function() {
                    if (mount.id === currentMountId) return;
                    currentMountId = mount.id;
                    renderMounts();
                    updateChromeForMount();
                    navigateTo(getCurrentState().currentPath || '');
                });
                mountsContainer.appendChild(button);
            });
        }

        function updateLocationDisplay() {
            locationInput.value = getVellumMountDisplayPath(getCurrentMount(), getCurrentState().currentPath || '');
        }

        function updateCompressVisibility() {
            if (!compressRowEl) return;
            var mount = getCurrentMount();
            compressRowEl.style.display = isSave && mount && mount.backend === 'server' && !opts.noCompress ? '' : 'none';
        }

        async function updateQuotaDisplay() {
            if (!quotaDiv || !isSave) return;
            var mount = getCurrentMount();
            var requestId = ++quotaRequestId;
            if (!mount) {
                quotaDiv.textContent = '';
                return;
            }
            quotaDiv.textContent = '';
            try {
                if (mount.backend === 'server') {
                    var serverQuota = await window.serverFiles.checkQuota();
                    if (requestId !== quotaRequestId) return;
                    quotaDiv.innerHTML = formatStorageQuotaHtml(serverQuota.usage, serverQuota.quota);
                    return;
                }
                if (mount.backend === 'vfs') {
                    var homeQuota = await window.virtualFS.quota();
                    if (requestId !== quotaRequestId) return;
                    quotaDiv.innerHTML = formatStorageQuotaHtml(homeQuota.usage, homeQuota.quota);
                    return;
                }
            } catch (e) {
                if (requestId !== quotaRequestId) return;
                quotaDiv.textContent = '';
            }
        }

        function updateChromeForMount() {
            updateLocationDisplay();
            updateCompressVisibility();
            updateQuotaDisplay();
        }

        function renderEntries() {
            var state = getCurrentState();
            var currentEntries = state && Array.isArray(state.entries) ? state.entries : [];
            entriesContainer.innerHTML = '';

            currentEntries.slice().sort(function(a, b) {
                var aDir = a.name.endsWith('/');
                var bDir = b.name.endsWith('/');
                if (aDir && !bDir) return -1;
                if (!aDir && bDir) return 1;
                return a.name.localeCompare(b.name);
            }).forEach(function(entry) {
                var row = document.createElement('div');
                row.className = 'server-file-row';

                var isDir = entry.name.endsWith('/');
                var displayName = isDir ? entry.name.slice(0, -1) : entry.name;
                var sizeStr = isDir ? '' : formatFileSize(entry.size || 0);
                var dateStr = entry.mtime ? formatFileDate(entry.mtime) : '';

                row.dataset.rawName = entry.name;

                var iconSpan = document.createElement('span');
                iconSpan.className = 'file-icon server-file-col-icon';
                iconSpan.textContent = isDir ? '\uD83D\uDCC1' : '\uD83D\uDCC4';
                var nameSpan = document.createElement('span');
                nameSpan.className = 'server-file-col-name';
                nameSpan.textContent = displayName;
                var sizeSpan = document.createElement('span');
                sizeSpan.className = 'server-file-col-size';
                sizeSpan.textContent = sizeStr;
                var dateSpan = document.createElement('span');
                dateSpan.className = 'server-file-col-date';
                dateSpan.textContent = dateStr;
                row.appendChild(iconSpan);
                row.appendChild(nameSpan);
                row.appendChild(sizeSpan);
                row.appendChild(dateSpan);

                row.addEventListener('click', function() {
                    entriesContainer.querySelectorAll('.server-file-row').forEach(function(node) { node.classList.remove('selected'); });
                    row.classList.add('selected');
                    if (!isDir && filenameInput) {
                        filenameInput.value = displayName;
                    }
                });

                row.addEventListener('dblclick', function() {
                    if (isDir) {
                        var stateForMount = getCurrentState();
                        var nextPath = stateForMount.currentPath ? (stateForMount.currentPath + '/' + displayName) : displayName;
                        navigateTo(nextPath);
                        return;
                    }
                    if (!isSave && !isDirectory && filenameInput) {
                        filenameInput.value = displayName;
                        actionBtn.click();
                    }
                });

                entriesContainer.appendChild(row);
            });
        }

        async function listDirectoryEntries(mount, targetPath) {
            if (mount.backend === 'server') {
                var rawServerEntries = await window.serverFiles.listDir(targetPath);
                return cleanServerDialogEntries(rawServerEntries);
            }
            var rawVfsEntries;
            try {
                rawVfsEntries = await window.virtualFS.list(targetPath || '');
            } catch (vfsErr) {
                var rawApi = window.virtualFS && window.virtualFS.raw;
                if (!rawApi || typeof rawApi.list !== 'function') throw vfsErr;
                rawVfsEntries = await rawApi.list(targetPath || '');
            }
            return (Array.isArray(rawVfsEntries) ? rawVfsEntries : []).map(function(entry) {
                return {
                    name: entry.name + (entry.isDir ? '/' : ''),
                    size: entry.size || 0,
                    mtime: entry.modified ? new Date(entry.modified).toISOString() : ''
                };
            });
        }
        async function ensureDirectoryExists(mount, targetPath) {
            if (!targetPath) return;
            if (mount.backend === 'server') {
                await window.serverFiles.mkdir(targetPath);
                return;
            }
            try {
                await window.virtualFS.mkdir(targetPath, 'file-dialog');
            } catch (vfsErr) {
                var rawApi = window.virtualFS && window.virtualFS.raw;
                if (!rawApi || typeof rawApi.mkdir !== 'function') throw vfsErr;
                await rawApi.mkdir(targetPath, 'file-dialog');
            }
        }

        async function navigateTo(dirPath) {
            var mount = getCurrentMount();
            var state = getCurrentState();
            if (!mount || !state || state.navigating) return;

            state.navigating = true;
            var targetPath = clampDialogPathToRoot(dirPath, mount.rootPath || '');
            state.currentPath = targetPath;
            updateLocationDisplay();

            try {
                if (state.dirCache[targetPath] !== undefined) {
                    state.entries = state.dirCache[targetPath];
                    renderEntries();
                    state.navigating = false;
                    return;
                }

                entriesContainer.innerHTML = '<div class="server-file-loading">Loading...</div>';
                state.entries = await listDirectoryEntries(mount, targetPath);
                state.dirCache[targetPath] = state.entries;
                if (mount.backend === 'vfs') {
                    showVellumStorageDebugAlert('navigate', mount, {
                        targetPath: String(targetPath || ''),
                        entryCount: state.entries.length,
                        firstEntries: state.entries.slice(0, 12).map(function(entry) { return entry && entry.name ? String(entry.name) : ''; })
                    });
                }
                renderEntries();
            } catch (err) {
                var notFound = /not found|does not exist/i.test(err && err.message ? err.message : '') || err.message === 'DIR_NOT_FOUND';
                if (notFound) {
                    try {
                        await ensureDirectoryExists(mount, targetPath);
                        state.entries = await listDirectoryEntries(mount, targetPath);
                        state.dirCache[targetPath] = state.entries;
                        if (mount.backend === 'vfs') {
                            showVellumStorageDebugAlert('navigate-recovered', mount, {
                                targetPath: String(targetPath || ''),
                                entryCount: state.entries.length,
                                firstEntries: state.entries.slice(0, 12).map(function(entry) { return entry && entry.name ? String(entry.name) : ''; })
                            });
                        }
                        renderEntries();
                    } catch (mkErr) {
                        if (mount.backend === 'vfs') {
                            showVellumStorageDebugAlert('navigate-error', mount, {
                                targetPath: String(targetPath || ''),
                                error: mkErr && mkErr.message ? String(mkErr.message) : String(mkErr || '')
                            });
                        }
                        entriesContainer.innerHTML = '<div class="server-file-error">Could not create directory.</div>';
                    }
                } else {
                    if (mount.backend === 'vfs') {
                        showVellumStorageDebugAlert('navigate-error', mount, {
                            targetPath: String(targetPath || ''),
                            error: err && err.message ? String(err.message) : String(err || '')
                        });
                    }
                    entriesContainer.innerHTML = '<div class="server-file-error">' + escapeHtml(
                        mount.backend === 'server'
                            ? getServerDialogErrorMessage(err, mode)
                            : ('Error: ' + (err && err.message ? err.message : 'Could not load directory.'))
                    ) + '</div>';
                }
            }

            state.navigating = false;
        }

        if (upBtn) {
            upBtn.addEventListener('click', function() {
                var mount = getCurrentMount();
                var state = getCurrentState();
                if (!mount || !state) return;
                if (!state.currentPath || state.currentPath === '' || state.currentPath === mount.rootPath) return;
                var parts = state.currentPath.split('/').filter(Boolean);
                parts.pop();
                navigateTo(clampDialogPathToRoot(parts.join('/'), mount.rootPath));
            });
        }

        if (newDirBtn) {
            newDirBtn.addEventListener('click', function() {
                var existing = dialog.querySelector('.server-file-newdir-inline');
                if (existing) {
                    existing.querySelector('input').focus();
                    return;
                }

                var toolbar = dialog.querySelector('.server-file-toolbar');
                var wrapper = document.createElement('div');
                wrapper.className = 'server-file-newdir-inline';
                wrapper.innerHTML = '<input type="text" placeholder="Folder name..." autofocus><button>OK</button><button>\u2715</button>';
                toolbar.appendChild(wrapper);

                var input = wrapper.querySelector('input');
                var okBtn = wrapper.querySelectorAll('button')[0];
                var cancelNewDir = wrapper.querySelectorAll('button')[1];

                var doCreate = async function() {
                    var folderName = input.value.trim();
                    if (!folderName) {
                        wrapper.remove();
                        return;
                    }
                    var mount = getCurrentMount();
                    var state = getCurrentState();
                    var newPath = state.currentPath ? (state.currentPath + '/' + folderName) : folderName;
                    try {
                        await ensureDirectoryExists(mount, newPath);
                        wrapper.remove();
                        delete state.dirCache[state.currentPath];
                        await navigateTo(state.currentPath);
                    } catch (err) {
                        if (err.message === 'ALREADY_EXISTS' || /already exists/i.test(err.message || '')) {
                            wrapper.remove();
                            navigateTo(newPath);
                        } else {
                            input.style.borderColor = '#f44336';
                        }
                    }
                };

                okBtn.addEventListener('click', doCreate);
                cancelNewDir.addEventListener('click', function() { wrapper.remove(); });
                input.addEventListener('keydown', function(e) {
                    if (e.key === 'Enter') {
                        e.stopPropagation();
                        doCreate();
                    } else if (e.key === 'Escape') {
                        e.stopPropagation();
                        wrapper.remove();
                    }
                });
                setTimeout(function() { input.focus(); }, 50);
            });
        }

        renderMounts();
        updateChromeForMount();

        return {
            overlay: overlay,
            dialog: dialog,
            mounts: mounts,
            navigateTo: navigateTo,
            filenameInput: filenameInput,
            actionBtn: actionBtn,
            cancelBtn: cancelBtn,
            closeBtn: closeBtn,
            compressCheck: compressCheck,
            currentMount: getCurrentMount,
            currentPath: function() { return getCurrentState().currentPath; },
            entries: function() { return getCurrentState().entries; },
            savePath: saveCurrentPathPreference,
            initialPath: getCurrentState().currentPath || ''
        };
    }

    function buildVellumStorageResult(mode, mountId, payload) {
        var mount = normalizeStorageChoiceId(mountId);
        if (mode === 'save') {
            if (!payload || !payload.saved) return { selected: false, saved: false, destination: mount };
            return Object.assign({ selected: true, destination: mount }, payload);
        }
        if (mode === 'directory') {
            if (!payload || !payload.selected) return { selected: false, path: null, source: mount };
            return Object.assign({ source: mount }, payload);
        }
        if (!payload || !payload.loaded) return { selected: false, loaded: false, source: mount };
        return Object.assign({ selected: true, source: mount }, payload);
    }

    function showVellumStorageDialog(options) {
        options = options || {};
        var mode = String(options.mode || 'open').toLowerCase();
        var isSave = mode === 'save';
        var isDirectory = mode === 'directory';
        var mounts = getVellumStorageMounts(options);

        return new Promise(function(resolve) {
            if (!mounts.length) {
                resolve(isSave
                    ? { selected: false, saved: false, destination: null }
                    : (isDirectory ? { selected: false, path: null, source: null } : { selected: false, loaded: false, source: null }));
                return;
            }

            if (currentDialog) currentDialog.remove();

            var browser = createVellumStorageBrowser({
                mode: mode,
                title: options.title || (isSave ? 'Save As (Vellum Storage)' : (isDirectory ? 'Select Folder (Vellum Storage)' : 'Open (Vellum Storage)')),
                defaultFilename: options.defaultFilename || '',
                mounts: mounts,
                initialMountId: options.initialMountId || options.source || options.destination || options.choice,
                mountSelectionKey: options.mountSelectionKey,
                noCompress: options.noCompress
            });

            document.body.appendChild(browser.overlay);
            currentDialog = browser.overlay;

            var doCancel = function() {
                closeDialog();
                resolve(isSave
                    ? { selected: false, saved: false, destination: browser.currentMount().id }
                    : (isDirectory
                        ? { selected: false, path: null, source: browser.currentMount().id }
                        : { selected: false, loaded: false, source: browser.currentMount().id }));
            };

            browser.cancelBtn.addEventListener('click', doCancel);
            browser.closeBtn.addEventListener('click', doCancel);
            browser.actionBtn.addEventListener('click', async function() {
                var mount = browser.currentMount();
                var curPath = browser.currentPath() || '';
                var curEntries = browser.entries();
                var filename = browser.filenameInput ? browser.filenameInput.value.trim() : '';

                if (!mount) {
                    doCancel();
                    return;
                }

                if (!isDirectory && !filename) {
                    if (browser.filenameInput) {
                        browser.filenameInput.style.borderColor = '#f44336';
                        browser.filenameInput.focus();
                    }
                    return;
                }

                browser.actionBtn.textContent = isDirectory ? 'Selecting...' : (isSave ? 'Saving...' : 'Loading...');
                browser.actionBtn.disabled = true;

                try {
                    if (isDirectory) {
                        browser.savePath();
                        closeDialog();
                        resolve(buildVellumStorageResult(mode, mount.id, withStorageLocationMetadata({
                            selected: true,
                            path: curPath
                        }, mount.backend, curPath)));
                        return;
                    }

                    var fullPath = curPath ? (curPath + '/' + filename) : filename;

                    if (isSave) {
                        if (mount.backend === 'vfs') {
                            var existingHomeFile = curEntries.find(function(entry) { return entry.name === filename; });
                            if (existingHomeFile) {
                                var overwriteHome = confirm('"' + filename + '" already exists.\nOverwrite?');
                                if (!overwriteHome) {
                                    browser.actionBtn.textContent = 'Save';
                                    browser.actionBtn.disabled = false;
                                    return;
                                }
                                try { await window.virtualFS.deleteFile(fullPath); } catch (e) {}
                            }

                            var appId = options.recentApp || options.app || 'save-dialog';
                            var mimeType = options.mimeType || 'application/json';
                            try {
                                await window.virtualFS.write(fullPath, options.content, appId, mimeType);
                            } catch (writeErr) {
                                var rawVfs = window.virtualFS && window.virtualFS.raw;
                                if (!rawVfs || typeof rawVfs.write !== 'function') throw writeErr;
                                await ensureRawParentChainForPath(fullPath);
                                await rawVfs.write(fullPath, options.content, appId, mimeType, {
                                    skipMirrorSync: false
                                });
                            }
                            browser.savePath();
                            recordRecentDocument({ backend: 'vfs', path: fullPath }, {
                                action: 'save',
                                app: options.recentApp || options.app || '',
                                source: mount.recentSourceSave
                            });
                            closeDialog();
                            resolve(buildVellumStorageResult(mode, mount.id, withStorageLocationMetadata({
                                saved: true,
                                path: fullPath
                            }, 'vfs', fullPath)));
                            return;
                        }

                        var rawBinary = !!options.rawBinary;
                        var rawBase64 = !!options.rawBase64;
                        var rawText = !!options.rawText;
                        var genericMode = rawBinary || rawBase64 || rawText || options.noCompress;
                        var compress = !!(browser.compressCheck && browser.compressCheck.checked);
                        if (compress && isAlreadyCompressedImageFilename(filename)) {
                            compress = false;
                        }
                        var finalName;
                        var baseName;
                        if (genericMode) {
                            finalName = filename;
                            if (compress && !/\.br$/i.test(finalName)) {
                                finalName += '.br';
                            }
                        } else {
                            baseName = stripStackedJsonCompressionExtensions(filename) || 'file';
                            finalName = normalizeJsonServerSaveFilename(baseName, compress);
                        }

                        var existingServerFile = curEntries.find(function(entry) { return entry.name === finalName; });
                        if (existingServerFile) {
                            var overwriteServer = confirm('"' + finalName + '" already exists.\nOverwrite?');
                            if (!overwriteServer) {
                                browser.actionBtn.textContent = 'Save';
                                browser.actionBtn.disabled = false;
                                return;
                            }
                            try {
                                await window.serverFiles.deleteFile(curPath ? (curPath + '/' + finalName) : finalName);
                            } catch (deleteErr) {
                                alert('Error overwriting file: ' + deleteErr.message);
                                browser.actionBtn.textContent = 'Save';
                                browser.actionBtn.disabled = false;
                                return;
                            }
                        }

                        var payload;
                        var actualName = finalName;
                        if (rawBinary) {
                            if (compress) {
                                try {
                                    var binaryBytes;
                                    if (options.content instanceof Uint8Array) {
                                        binaryBytes = options.content;
                                    } else if (options.content instanceof ArrayBuffer) {
                                        binaryBytes = new Uint8Array(options.content);
                                    } else if (typeof Blob !== 'undefined' && options.content instanceof Blob) {
                                        binaryBytes = new Uint8Array(await options.content.arrayBuffer());
                                    } else {
                                        throw new Error('Unsupported binary content for server save.');
                                    }
                                    payload = await brCompressBytesToBase64(binaryBytes);
                                } catch (brErr) {
                                    console.warn('[save] Brotli failed, saving uncompressed:', brErr.message);
                                    payload = options.content;
                                    actualName = finalName.replace(/\.br$/i, '');
                                }
                            } else {
                                payload = options.content;
                            }
                        } else if (rawBase64) {
                            if (compress) {
                                try {
                                    payload = await brCompressBytesToBase64(base64ToUint8Array(options.content));
                                } catch (brErr2) {
                                    console.warn('[save] Brotli failed, saving uncompressed:', brErr2.message);
                                    payload = options.content;
                                    actualName = finalName.replace(/\.br$/i, '');
                                }
                            } else {
                                payload = options.content;
                            }
                        } else if (rawText) {
                            if (compress) {
                                try {
                                    payload = await brCompress(options.content);
                                } catch (brErr3) {
                                    console.warn('[save] Brotli failed, saving uncompressed:', brErr3.message);
                                    payload = btoa(unescape(encodeURIComponent(options.content)));
                                    actualName = finalName.replace(/\.br$/i, '');
                                }
                            } else {
                                payload = btoa(unescape(encodeURIComponent(options.content)));
                            }
                        } else if (compress) {
                            try {
                                payload = await brCompress(options.content);
                            } catch (brErr4) {
                                console.warn('[save] Brotli failed, saving uncompressed:', brErr4.message);
                                payload = btoa(unescape(encodeURIComponent(options.content)));
                                actualName = baseName + '.json';
                            }
                        } else {
                            payload = btoa(unescape(encodeURIComponent(options.content)));
                        }

                        await window.serverFiles.uploadFile(actualName, payload, curPath);
                        browser.savePath();
                        var savedPath = (curPath ? (curPath + '/') : '') + actualName;
                        recordRecentServerDocument(savedPath, {
                            action: 'save',
                            app: options.recentApp || options.app || '',
                            source: mount.recentSourceSave
                        });
                        closeDialog();
                        resolve(buildVellumStorageResult(mode, mount.id, withStorageLocationMetadata({
                            saved: true,
                            path: savedPath
                        }, 'server', savedPath)));
                        return;
                    }

                    if (mount.backend === 'vfs') {
                        var selectedHomeEntry = curEntries.find(function(entry) { return entry && entry.name === filename; }) || null;
                        if (typeof hydrateVfsOpenEntryMetadata === 'function') {
                            selectedHomeEntry = await hydrateVfsOpenEntryMetadata(fullPath, selectedHomeEntry);
                        } else if (!selectedHomeEntry && window.virtualFS && typeof window.virtualFS.getMetadata === 'function') {
                            selectedHomeEntry = await window.virtualFS.getMetadata(fullPath).catch(function () { return null; });
                        }
                        if (typeof logMediaStorageDiagnostic === 'function') {
                            logMediaStorageDiagnostic(options, 'vellum-home-selected-entry', {
                                path: fullPath,
                                size: Number(selectedHomeEntry && selectedHomeEntry.size || 0) || 0,
                                mimeType: String(selectedHomeEntry && selectedHomeEntry.mimeType || '').trim(),
                                referenceOnly: typeof shouldReturnStorageReference === 'function' && shouldReturnStorageReference(options),
                                binary: typeof isStorageBinaryOpen === 'function' && isStorageBinaryOpen(options)
                            });
                        }
                        if (typeof shouldReturnStorageReference === 'function' && shouldReturnStorageReference(options)) {
                            browser.savePath();
                            recordRecentDocument({ backend: 'vfs', path: fullPath }, {
                                action: 'open',
                                app: options.recentApp || options.app || '',
                                source: mount.recentSourceOpen
                            });
                            closeDialog();
                            var vellumHomeReferencePayload = (typeof isStorageBinaryOpen === 'function' && isStorageBinaryOpen(options) && typeof buildAutomaticStorageBinaryReferencePayload === 'function')
                                ? await buildAutomaticStorageBinaryReferencePayload(filename, fullPath, 'vfs', selectedHomeEntry, options)
                                : buildStorageReferenceOpenPayload(filename, fullPath, 'vfs', selectedHomeEntry);
                            resolve(buildVellumStorageResult(mode, mount.id, withStorageLocationMetadata(
                                vellumHomeReferencePayload,
                                'vfs',
                                fullPath
                            )));
                            if (typeof logMediaStorageDiagnostic === 'function') {
                                logMediaStorageDiagnostic(options, 'vellum-home-reference-only', {
                                    path: fullPath,
                                    hasUrl: !!(vellumHomeReferencePayload && vellumHomeReferencePayload.url),
                                    hasBlob: !!(vellumHomeReferencePayload && vellumHomeReferencePayload.blob instanceof Blob)
                                });
                            }
                            return;
                        }
                        if (typeof assertStorageTextOpenWithinLimit === 'function') {
                            try {
                                assertStorageTextOpenWithinLimit(selectedHomeEntry && selectedHomeEntry.size, filename, options);
                            } catch (limitErr) {
                                if (typeof logMediaStorageDiagnostic === 'function') {
                                    logMediaStorageDiagnostic(options, 'vellum-home-limit-hit', {
                                        path: fullPath,
                                        size: Number(selectedHomeEntry && selectedHomeEntry.size || 0) || 0,
                                        message: limitErr && limitErr.message ? limitErr.message : ''
                                    });
                                }
                                if ((typeof shouldReturnStorageReferenceOnLimit === 'function' && shouldReturnStorageReferenceOnLimit(options)) || (typeof isStorageBinaryOpen === 'function' && isStorageBinaryOpen(options))) {
                                    browser.savePath();
                                    recordRecentDocument({ backend: 'vfs', path: fullPath }, {
                                        action: 'open',
                                        app: options.recentApp || options.app || '',
                                        source: mount.recentSourceOpen
                                    });
                                    closeDialog();
                                    resolve(buildVellumStorageResult(mode, mount.id, withStorageLocationMetadata(
                                        await buildAutomaticStorageLargeOpenPayload(
                                            filename,
                                            fullPath,
                                            'vfs',
                                            selectedHomeEntry,
                                            options,
                                            limitErr.message || ''
                                        ),
                                        'vfs',
                                        fullPath
                                    )));
                                    if (typeof logMediaStorageDiagnostic === 'function') {
                                        logMediaStorageDiagnostic(options, 'vellum-home-large-payload', {
                                            path: fullPath
                                        });
                                    }
                                    return;
                                }
                                throw limitErr;
                            }
                        }
                        if (typeof logMediaStorageDiagnostic === 'function') {
                            logMediaStorageDiagnostic(options, 'vellum-home-direct-read', {
                                path: fullPath,
                                size: Number(selectedHomeEntry && selectedHomeEntry.size || 0) || 0
                            });
                        }
                        var homeResult = await window.virtualFS.read(fullPath);
                        var homeContent = homeResult.data;
                        if (typeof decodeVfsOpenContent === 'function') {
                            homeContent = await decodeVfsOpenContent(homeResult.data, filename, options);
                        }
                        browser.savePath();
                        recordRecentDocument({ backend: 'vfs', path: fullPath }, {
                            action: 'open',
                            app: options.recentApp || options.app || '',
                            source: mount.recentSourceOpen
                        });
                        closeDialog();
                        resolve(buildVellumStorageResult(mode, mount.id, withStorageLocationMetadata({
                            loaded: true,
                            content: homeContent,
                            filename: homeResult.metadata.name,
                            path: fullPath,
                            mimeType: (homeResult.metadata && homeResult.metadata.mimeType) ? homeResult.metadata.mimeType : '',
                            size: Number(homeResult.metadata && homeResult.metadata.size || selectedHomeEntry && selectedHomeEntry.size || 0) || 0
                        }, 'vfs', fullPath)));
                        return;
                    }

                    var selectedServerEntry = curEntries.find(function(entry) { return entry && entry.name === filename; }) || null;
                    if (typeof shouldReturnStorageReference === 'function' && shouldReturnStorageReference(options)) {
                        browser.savePath();
                        recordRecentServerDocument(fullPath, {
                            action: 'open',
                            app: options.recentApp || options.app || '',
                            source: mount.recentSourceOpen
                        });
                        closeDialog();
                        var vellumServerReferencePayload = (typeof isStorageBinaryOpen === 'function' && isStorageBinaryOpen(options) && typeof buildAutomaticStorageBinaryReferencePayload === 'function')
                            ? await buildAutomaticStorageBinaryReferencePayload(filename, fullPath, 'server', selectedServerEntry, options)
                            : buildStorageReferenceOpenPayload(filename, fullPath, 'server', selectedServerEntry);
                        resolve(buildVellumStorageResult(mode, mount.id, withStorageLocationMetadata(
                            vellumServerReferencePayload,
                            'server',
                            fullPath
                        )));
                        return;
                    }
                    if (typeof assertStorageTextOpenWithinLimit === 'function') {
                        try {
                            assertStorageTextOpenWithinLimit(selectedServerEntry && selectedServerEntry.size, filename, options);
                        } catch (limitErr2) {
                            if ((typeof shouldReturnStorageReferenceOnLimit === 'function' && shouldReturnStorageReferenceOnLimit(options)) || (typeof isStorageBinaryOpen === 'function' && isStorageBinaryOpen(options))) {
                                browser.savePath();
                                recordRecentServerDocument(fullPath, {
                                    action: 'open',
                                    app: options.recentApp || options.app || '',
                                    source: mount.recentSourceOpen
                                });
                                closeDialog();
                                resolve(buildVellumStorageResult(mode, mount.id, withStorageLocationMetadata(
                                    await buildAutomaticStorageLargeOpenPayload(
                                        filename,
                                        fullPath,
                                        'server',
                                        selectedServerEntry,
                                        options,
                                        limitErr2.message || ''
                                    ),
                                    'server',
                                    fullPath
                                )));
                                return;
                            }
                            throw limitErr2;
                        }
                    }
                    var serverResult = await window.serverFiles.downloadFile(
                        fullPath,
                        options.rawBinary ? { responseType: 'blob', decompress: !!options.decompress } : undefined
                    );
                    var fileContent;
                    var fileBlob = null;
                    if (options.rawBinary) {
                        fileBlob = serverResult.blob || null;
                        fileContent = null;
                    } else if (options.binary) {
                        fileContent = serverResult.content;
                    } else if (filename.endsWith('.br')) {
                        fileContent = await brDecompress(serverResult.content);
                    } else {
                        fileContent = decodeURIComponent(escape(atob(serverResult.content)));
                    }
                    browser.savePath();
                    recordRecentServerDocument(fullPath, {
                        action: 'open',
                        app: options.recentApp || options.app || '',
                        source: mount.recentSourceOpen
                    });
                    closeDialog();
                        resolve(buildVellumStorageResult(mode, mount.id, withStorageLocationMetadata({
                            loaded: true,
                            content: fileContent,
                            blob: fileBlob,
                            filename: serverResult.filename,
                            path: fullPath,
                            mimeType: (serverResult && serverResult.metadata && serverResult.metadata.mimeType) ? serverResult.metadata.mimeType : '',
                            size: Number(serverResult && serverResult.metadata && serverResult.metadata.size || selectedServerEntry && selectedServerEntry.size || 0) || 0
                        }, 'server', fullPath)));
                } catch (err) {
                    browser.actionBtn.textContent = isDirectory ? 'Select' : (isSave ? 'Save' : 'Open');
                    browser.actionBtn.disabled = false;
                    if (mount.backend === 'server') {
                        if (isSave) {
                            if (err.message === 'QUOTA_EXCEEDED') {
                                alert('Server storage quota exceeded. Delete some files to make room.');
                            } else if (/too\s*large/i.test(err.message || '')) {
                                alert('Upload too large for server limit.');
                            } else if (err.message === 'NOT_LOGGED_IN') {
                                alert('Please log in to the server first.');
                            } else {
                                alert('Error saving file: ' + (err && err.message ? err.message : 'Unknown error'));
                            }
                        } else if (err.message === 'FILE_NOT_FOUND') {
                            alert('File not found on Remote.');
                        } else {
                            alert('Error loading file: ' + err.message);
                        }
                    } else if (isSave && /quota/i.test(err.message || '')) {
                        alert('Home storage quota exceeded. Delete some files to make room.');
                    } else if (!isSave && /not found/i.test(err.message || '')) {
                        alert('File not found in Main.');
                    } else {
                        var actionLabel = isSave ? 'saving' : 'loading';
                        alert('Error ' + actionLabel + ' file: ' + formatVellumStorageError(err));
                    }
                }
            });

            browser.navigateTo(browser.initialPath);
            setTimeout(function() {
                if (browser.filenameInput) browser.filenameInput.focus();
                else if (browser.actionBtn) browser.actionBtn.focus();
            }, 100);

            var handleKeydown = function(e) {
                if (currentDialog !== browser.overlay) {
                    document.removeEventListener('keydown', handleKeydown);
                    return;
                }
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    document.removeEventListener('keydown', handleKeydown);
                    doCancel();
                }
            };
            document.addEventListener('keydown', handleKeydown);
            browser.overlay.addEventListener('click', function(e) {
                if (e.target === browser.overlay) {
                    document.removeEventListener('keydown', handleKeydown);
                    doCancel();
                }
            });
        });
    }

    window.vellumStorageDialogs = window.vellumStorageDialogs || {};
    window.vellumStorageDialogs.show = showVellumStorageDialog;
})();
