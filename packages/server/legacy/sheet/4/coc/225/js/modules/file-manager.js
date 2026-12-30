// ===== NORTON COMMANDER FILE MANAGER =====
// Dual-pane file manager for Remote, Main, and device file transfers

(function() {
    'use strict';

    var FM = {
        // === STATE ===
        state: {
            left: { mode: 'vfs', path: '', entries: [], localFiles: [], cursorIndex: 0, selectedSet: new Set(), sortField: 'name', sortAsc: true },
            right: { mode: 'server', path: '', entries: [], localFiles: [], cursorIndex: 0, selectedSet: new Set(), sortField: 'name', sortAsc: true },
            activePane: 'left',
            operationCancelled: false,
            copyOperationId: '',
            copyPhase: '',
            copyFailed: false
        },

        // === DOM REFS ===
        panel: null,
        leftPane: null,
        rightPane: null,
        progressOverlay: null,
        fileInput: null,
        trashDirName: '.trash',
        trashMetaSuffix: '.meta.json',

        logDiagnostic: function(message, details) {
            try {
                if (window.activityLog && typeof window.activityLog.log === 'function') {
                    var detailParts = ['[File Manager]', String(message || '').trim() || 'event'];
                    if (details && typeof details === 'object') {
                        Object.keys(details).forEach(function(key) {
                            var value = details[key];
                            if (value === undefined || value === null || value === '') return;
                            if (Array.isArray(value)) value = value.join(', ');
                            else if (typeof value === 'object') value = JSON.stringify(value);
                            detailParts.push(String(key) + '=' + String(value));
                        });
                    }
                    window.activityLog.log('file-op', detailParts.join(' '), details || {});
                }
            } catch (_err) {
                // Ignore logging failures.
            }
        },

        reportCopyPhase: function(stage, details) {
            try {
                if (typeof fetch !== 'function') return;
                var operationId = String(this.state.copyOperationId || '');
                if (!operationId) return;
                this.state.copyPhase = String(stage || 'unknown');
                var safeDetails = details && typeof details === 'object' ? details : {};
                var build = window.VELLUM_BUILD || {};
                var browserOrigin = '';
                try { browserOrigin = String(window.location && window.location.origin || ''); } catch (_originErr) {}
                fetch('/api/vellumos/journey-event', {
                    method: 'POST',
                    credentials: 'include',
                    keepalive: true,
                    headers: { 'X-TSim-Request': '1', 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        journeyId: operationId,
                        operationId: operationId,
                        stage: 'file-copy-' + String(stage || 'unknown').replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
                        outcome: stage === 'failed' ? 'failed' : (stage === 'completed' ? 'ok' : 'progress'),
                        code: String(safeDetails.code || '').slice(0, 80),
                        detail: JSON.stringify({
                            sourceMode: String(safeDetails.sourceMode || '').slice(0, 20),
                            destinationMode: String(safeDetails.destinationMode || '').slice(0, 20),
                            count: Math.max(0, Number(safeDetails.count) || 0),
                            bytes: Math.max(0, Number(safeDetails.bytes) || 0),
                            buildId: String(build.id || window.APP_BUILD_ID || 'development').slice(0, 24),
                            browserOrigin: browserOrigin.slice(0, 100),
                            apiOrigin: String(safeDetails.targetClass || safeDetails.apiOrigin || 'same-origin').slice(0, 24),
                            attempt: Math.max(0, Number(safeDetails.attempt) || 0),
                            maxAttempts: Math.max(0, Number(safeDetails.maxAttempts) || 0),
                            queued: Math.max(0, Number(safeDetails.queued) || 0),
                            active: Math.max(0, Number(safeDetails.active) || 0)
                        })
                    })
                }).catch(function() {});
            } catch (_err) {
                // Diagnostics must never block file operations.
            }
        },

        withTimeout: function(promise, timeoutMs, code) {
            var timeout = Math.max(1000, Number(timeoutMs) || 10000);
            return new Promise(function(resolve, reject) {
                var settled = false;
                var timer = setTimeout(function() {
                    if (settled) return;
                    settled = true;
                    var error = new Error(String(code || 'FILE_OPERATION_TIMEOUT'));
                    error.code = String(code || 'FILE_OPERATION_TIMEOUT');
                    reject(error);
                }, timeout);
                Promise.resolve(promise).then(function(value) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    resolve(value);
                }, function(error) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    reject(error);
                });
            });
        },

        readVfsBlobForCopy: async function(vfsPath, mimeType) {
            try {
                return await this.withTimeout(this.readVfsBlob(vfsPath, mimeType), 8000, 'VFS_LOCAL_READ_TIMEOUT');
            } catch (localError) {
                this.reportCopyPhase('mirror-fallback', {
                    sourceMode: 'vfs',
                    destinationMode: 'server',
                    code: localError && (localError.code || localError.message)
                });
                await this.withTimeout(this.ensureMirroredPathFlushed(vfsPath, {
                    route: 'copyVfsToServer'
                }), 5000, 'VFS_MIRROR_FLUSH_TIMEOUT').catch(function() { return false; });
                var directUrl = this.getHomeDirectFileUrl(vfsPath);
                if (!directUrl) throw localError;
                var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
                var timer = controller ? setTimeout(function() { controller.abort(); }, 15000) : null;
                try {
                    var response = await fetch(directUrl, {
                        method: 'GET',
                        credentials: 'include',
                        cache: 'no-store',
                        signal: controller ? controller.signal : undefined
                    });
                    if (!response.ok) {
                        var mirrorError = new Error('VFS_SERVER_MIRROR_HTTP_' + response.status);
                        mirrorError.code = 'VFS_SERVER_MIRROR_HTTP_' + response.status;
                        throw mirrorError;
                    }
                    var blob = await response.blob();
                    if (!(blob instanceof Blob)) throw new Error('VFS_SERVER_MIRROR_INVALID');
                    return { metadata: null, blob: blob, source: 'server-mirror' };
                } catch (mirrorReadError) {
                    if (mirrorReadError && mirrorReadError.name === 'AbortError') {
                        var timeoutError = new Error('VFS_SERVER_MIRROR_TIMEOUT');
                        timeoutError.code = 'VFS_SERVER_MIRROR_TIMEOUT';
                        throw timeoutError;
                    }
                    throw mirrorReadError;
                } finally {
                    if (timer) clearTimeout(timer);
                }
            }
        },

        inferMimeFromPath: function(path) {
            var normalized = String(path || '').toLowerCase();
            var ext = normalized.split('.').pop();
            var mimeMap = {
                jpg: 'image/jpeg',
                jpeg: 'image/jpeg',
                png: 'image/png',
                gif: 'image/gif',
                webp: 'image/webp',
                avif: 'image/avif',
                bmp: 'image/bmp',
                svg: 'image/svg+xml',
                pdf: 'application/pdf',
                mp3: 'audio/mpeg',
                wav: 'audio/wav',
                ogg: 'audio/ogg',
                m4a: 'audio/mp4',
                aac: 'audio/aac',
                flac: 'audio/flac',
                mp4: 'video/mp4',
                webm: 'video/webm',
                mov: 'video/quicktime',
                avi: 'video/x-msvideo',
                mkv: 'video/x-matroska'
            };
            return mimeMap[ext] || 'application/octet-stream';
        },

        getMirrorCacheCandidatePaths: function(vfsPath) {
            var normalized = String(vfsPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
            var out = [];
            if (normalized) out.push(normalized);
            var match = normalized.match(/^home\/([^/]+)\/(.+)$/i);
            if (match) {
                var owner = String(match[1] || '').trim();
                var relPath = String(match[2] || '').replace(/^\/+/, '').trim();
                if (owner && relPath) {
                    var cacheId = ('home/' + owner).replace(/[^a-zA-Z0-9._-]+/g, '_');
                    out.push('.mirror-cache/mounts/' + cacheId + '/' + relPath);
                }
            }
            return out.filter(Boolean);
        },

        readRawVfsBlobCandidates: async function(vfsPath, fallbackMimeType) {
            if (!window.virtualFS || !window.virtualFS.raw || typeof window.virtualFS.raw.readBlob !== 'function') {
                return null;
            }
            var candidates = this.getMirrorCacheCandidatePaths(vfsPath);
            for (var i = 0; i < candidates.length; i++) {
                var candidatePath = candidates[i];
                try {
                    var rawResult = await window.virtualFS.raw.readBlob(candidatePath);
                    var rawBlob = rawResult && rawResult.blob instanceof Blob
                        ? rawResult.blob
                        : new Blob([], { type: fallbackMimeType || this.inferMimeFromPath(vfsPath) });
                    this.logDiagnostic('raw-readBlob-hit', {
                        path: vfsPath,
                        candidatePath: candidatePath,
                        blobSize: Number(rawBlob && rawBlob.size || 0) || 0,
                        blobType: String(rawBlob && rawBlob.type || '')
                    });
                    return {
                        metadata: rawResult && rawResult.metadata ? rawResult.metadata : null,
                        blob: rawBlob
                    };
                } catch (_rawErr) {
                    this.logDiagnostic('raw-readBlob-miss', {
                        path: vfsPath,
                        candidatePath: candidatePath
                    });
                }
            }
            return null;
        },

        readVfsBlob: async function(vfsPath, fallbackMimeType) {
            var rawBlobResult = await this.readRawVfsBlobCandidates(vfsPath, fallbackMimeType);
            if (rawBlobResult && rawBlobResult.blob instanceof Blob && Number(rawBlobResult.blob.size || 0) > 0) {
                return rawBlobResult;
            }
            if (window.virtualFS && typeof window.virtualFS.readBlob === 'function') {
                try {
                    var blobResult = await window.virtualFS.readBlob(vfsPath);
                    return {
                        metadata: blobResult && blobResult.metadata ? blobResult.metadata : null,
                        blob: blobResult && blobResult.blob instanceof Blob
                            ? blobResult.blob
                            : new Blob([], { type: fallbackMimeType || this.inferMimeFromPath(vfsPath) })
                    };
                } catch (readBlobErr) {
                    var rawBlobRetry = await this.readRawVfsBlobCandidates(vfsPath, fallbackMimeType);
                    if (rawBlobRetry && rawBlobRetry.blob instanceof Blob && Number(rawBlobRetry.blob.size || 0) > 0) {
                        return rawBlobRetry;
                    }
                    throw readBlobErr;
                }
            }
            var readResult = await window.virtualFS.read(vfsPath);
            var data = readResult ? readResult.data : null;
            var mimeType = (readResult && readResult.metadata && readResult.metadata.mimeType) || fallbackMimeType || this.inferMimeFromPath(vfsPath);
            if (data instanceof Blob) {
                return {
                    metadata: readResult && readResult.metadata ? readResult.metadata : null,
                    blob: data
                };
            }
            if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
                return {
                    metadata: readResult && readResult.metadata ? readResult.metadata : null,
                    blob: new Blob([data], { type: mimeType })
                };
            }
            return {
                metadata: readResult && readResult.metadata ? readResult.metadata : null,
                blob: new Blob([String(data == null ? '' : data)], { type: mimeType })
            };
        },

        getServerDirectFileUrl: function(filePath) {
            if (!window.serverFiles || typeof window.serverFiles.getDownloadUrl !== 'function') return '';
            return window.serverFiles.getDownloadUrl(filePath, { raw: true, view: true });
        },

        getHomeDirectFileUrl: function(vfsPath) {
            var normalized = String(vfsPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
            if (window.storageE2EE &&
                typeof window.storageE2EE.isProtectedPath === 'function' &&
                window.storageE2EE.isProtectedPath(normalized)) {
                return '';
            }
            var match = normalized.match(/^home\/([^/]+)\/(.+)$/i);
            if (!match) return '';
            var owner = String(match[1] || '').trim();
            var relPath = String(match[2] || '').replace(/^\/+/, '').trim();
            if (!owner || !relPath) return '';
            var encodedRel = relPath.split('/').filter(Boolean).map(function(segment) {
                return encodeURIComponent(segment);
            }).join('/');
            if (!encodedRel) return '';
            try {
                return new URL('/_homeu/' + encodeURIComponent(owner) + '/' + encodedRel, location.origin).pathname;
            } catch (_err) {
                return '/_homeu/' + encodeURIComponent(owner) + '/' + encodedRel;
            }
        },

        probeDirectStreamUrl: async function(url, details) {
            var targetUrl = String(url || '').trim();
            if (!targetUrl || typeof fetch !== 'function') {
                return { ok: false, reason: 'unavailable' };
            }
            try {
                var response = await fetch(targetUrl, {
                    method: 'GET',
                    headers: { Range: 'bytes=0-0' },
                    cache: 'no-store'
                });
                var contentRange = String(response.headers.get('content-range') || '').trim();
                var contentLength = Number(response.headers.get('content-length') || 0) || 0;
                var mimeType = String(response.headers.get('content-type') || '').trim();
                var rangeMatch = contentRange.match(/\/(\d+)$/);
                var totalSize = rangeMatch ? (Number(rangeMatch[1]) || 0) : 0;
                var ok = !!response.ok && (response.status === 206 || totalSize > 0 || contentLength > 0);
                this.logDiagnostic('direct-url-probe', Object.assign({
                    url: targetUrl,
                    status: response.status,
                    ok: ok,
                    contentRange: contentRange,
                    contentLength: contentLength,
                    totalSize: totalSize,
                    mimeType: mimeType
                }, details || {}));
                return {
                    ok: ok,
                    status: response.status,
                    contentRange: contentRange,
                    contentLength: contentLength,
                    totalSize: totalSize,
                    mimeType: mimeType
                };
            } catch (err) {
                this.logDiagnostic('direct-url-probe-error', Object.assign({
                    url: targetUrl,
                    error: err && err.message ? err.message : String(err || 'unknown')
                }, details || {}));
                return {
                    ok: false,
                    reason: err && err.message ? err.message : 'probe-failed'
                };
            }
        },

        ensureMirroredPathFlushed: async function(vfsPath, details) {
            var normalized = String(vfsPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
            if (!normalized || !window.mirrorMountManager || typeof window.mirrorMountManager.findRootForPath !== 'function' || typeof window.mirrorMountManager.flushDirty !== 'function') {
                return false;
            }
            try {
                var rootInfo = await window.mirrorMountManager.findRootForPath(normalized);
                if (!rootInfo || !rootInfo.path) return false;
                this.logDiagnostic('mirror-flush-start', Object.assign({
                    path: normalized,
                    root: rootInfo.path
                }, details || {}));
                await window.mirrorMountManager.flushDirty(rootInfo.path, {
                    reason: 'file-manager-direct-read'
                });
                this.logDiagnostic('mirror-flush-done', Object.assign({
                    path: normalized,
                    root: rootInfo.path
                }, details || {}));
                return true;
            } catch (err) {
                this.logDiagnostic('mirror-flush-error', Object.assign({
                    path: normalized,
                    error: err && err.message ? err.message : String(err || 'unknown')
                }, details || {}));
                return false;
            }
        },

        // ========================
        // INITIALIZATION
        // ========================
        init: function() {
            this.panel = document.getElementById('fileManagerPanel');
            if (!this.panel) return;
            this.leftPane = this.panel.querySelector('.fm-pane[data-pane="left"]');
            this.rightPane = this.panel.querySelector('.fm-pane[data-pane="right"]');
            this.progressOverlay = this.panel.querySelector('.fm-progress-overlay');
            this.fileInput = this.panel.querySelector('.fm-file-input');
            this.bindEvents();
            this.loadPreferences();
        },

        bindEvents: function() {
            var self = this;

            // Toggle button
            var toggleBtn = document.getElementById('toggleFileManager');
            if (toggleBtn) toggleBtn.addEventListener('click', function() { self.toggle(); });

            // Close button
            var closeBtn = this.panel.querySelector('.btn-close');
            if (closeBtn) closeBtn.addEventListener('click', function() { self.close(); });

            // Pane clicks - set active
            [this.leftPane, this.rightPane].forEach(function(paneEl) {
                if (!paneEl) return;
                var paneId = paneEl.dataset.pane;
                paneEl.addEventListener('mousedown', function() {
                    self.setActivePane(paneId);
                });
            });

            // Toolbar buttons
            this.panel.querySelectorAll('.fm-tb-btn').forEach(function(btn) {
                btn.addEventListener('click', function() {
                    var action = btn.dataset.action;
                    if (action === 'refresh') self.refreshBothPanes();
                    else if (action === 'swap') self.swapPanes();
                    else if (action === 'home') self.goHome(self.state.activePane);
                });
            });

            // Mode selects
            this.panel.querySelectorAll('.fm-pane-mode').forEach(function(sel) {
                sel.addEventListener('change', function() {
                    self.setMode(sel.dataset.pane, sel.value);
                });
            });

            // Path inputs
            this.panel.querySelectorAll('.fm-path-input').forEach(function(input) {
                var paneEl = input.closest('.fm-pane');
                if (!paneEl) return;
                var paneId = paneEl.dataset.pane;
                input.addEventListener('focus', function() {
                    self.setActivePane(paneId);
                });
                input.addEventListener('keydown', function(e) {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        self.commitPathInput(paneId, input.value);
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        self.updatePathDisplay(paneId, { force: true });
                        input.blur();
                    }
                });
                input.addEventListener('blur', function() {
                    self.updatePathDisplay(paneId, { force: true });
                });
            });

            // Up buttons
            this.panel.querySelectorAll('.fm-btn-up').forEach(function(btn) {
                var paneEl = btn.closest('.fm-pane');
                if (paneEl) btn.addEventListener('click', function() {
                    var paneId = paneEl.dataset.pane;
                    var paneState = self.getPaneState(paneId);
                    if (paneState && paneState.mode === 'local') {
                        self.reopenLocalPicker(paneId);
                        return;
                    }
                    self.goUp(paneId);
                });
            });

            // Column header sort
            this.panel.querySelectorAll('.fm-sortable').forEach(function(col) {
                col.addEventListener('click', function() {
                    var paneEl = col.closest('.fm-pane');
                    if (paneEl) self.toggleSort(paneEl.dataset.pane, col.dataset.sort);
                });
            });

            // Function key buttons
            this.panel.querySelectorAll('.fm-fn').forEach(function(btn) {
                btn.addEventListener('click', function() {
                    var fn = parseInt(btn.dataset.fn);
                    self.handleFnKey(fn);
                });
            });

            // Progress cancel
            var cancelBtn = this.panel.querySelector('.fm-progress-cancel');
            if (cancelBtn) cancelBtn.addEventListener('click', function() {
                if (self.state.copyFailed) {
                    self.hideProgress();
                    return;
                }
                self.state.operationCancelled = true;
                if (window.serverFiles && typeof window.serverFiles.cancelOperation === 'function') {
                    window.serverFiles.cancelOperation(self.state.copyOperationId);
                }
            });

            // File input for local pane
            if (this.fileInput) {
                this.fileInput.addEventListener('change', function(e) {
                    if (e.target.files && e.target.files.length > 0) {
                        var targetPane = e.target._targetPane || self.state.activePane;
                        self.addLocalFiles(targetPane, Array.from(e.target.files));
                        e.target._targetPane = null;
                        e.target.value = '';
                    }
                });
            }

            // Keyboard handler
            document.addEventListener('keydown', function(e) { self.handleKeyDown(e); });

            // Bring to front on mousedown
            this.panel.addEventListener('mousedown', function() {
                if (window.bringToFront) window.bringToFront(self.panel);
            });

            // Refresh on maximize/restore and minimize-restore
            var maximizeBtn = this.panel.querySelector('.btn-maximize');
            if (maximizeBtn) {
                maximizeBtn.addEventListener('click', function(e) {
                    e.stopPropagation();
                    if (typeof window.togglePanelMaximize === 'function') {
                        window.togglePanelMaximize(self.panel, maximizeBtn);
                    }
                    setTimeout(function() { self.refreshBothPanes(); }, 150);
                });
            }
            var minimizeBtn = this.panel.querySelector('.btn-minimize');
            if (minimizeBtn) {
                minimizeBtn.addEventListener('click', function() {
                    // Check state AFTER setupPanelControls handler has toggled it
                    setTimeout(function() {
                        var ms = self.panel._minimizeState;
                        if (!ms || !ms.isMinimized) {
                            // Panel was just restored (not minimized) — refresh
                            self.refreshBothPanes();
                        }
                    }, 150);
                });
            }
        },

        // ========================
        // PANEL TOGGLE
        // ========================
        toggle: function() {
            if (!this.panel) return;
            if (typeof window.smartTogglePanel === 'function') {
                var self = this;
                window.smartTogglePanel(this.panel, function() { self.onOpen(); }, null);
            } else {
                var isVisible = this.panel.style.display !== 'none';
                if (isVisible) { this.close(); } else { this.open(); }
            }
        },

        open: function() {
            if (typeof showPanelDisplay === 'function') {
                showPanelDisplay(this.panel);
            } else {
                this.panel.style.display = 'block';
            }
            if (window.bringToFront) window.bringToFront(this.panel);
            if (window.updateTaskbarEntry) window.updateTaskbarEntry('fileManagerPanel', false);
            this.onOpen();
            if (window.saveWindowState) window.saveWindowState('fileManagerPanel');
        },

        close: function() {
            if (typeof window.closePanel === 'function') {
                window.closePanel(this.panel);
            } else {
                this.panel.style.display = 'none';
                if (window.removeTaskbarEntry) window.removeTaskbarEntry('fileManagerPanel');
                if (window.saveWindowState) window.saveWindowState('fileManagerPanel');
            }
        },

        onOpen: function() {
            var self = this;
            var isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;
            ['left', 'right'].forEach(function(id) {
                var ps = self.getPaneState(id);
                if (ps.mode === 'server') {
                    if (!isLoggedIn) {
                        var el = self.getPaneEl(id).querySelector('.fm-pane-entries');
                        if (el) el.innerHTML = '<div class="fm-empty">Not logged in.<br>Please log in first.</div>';
                    } else {
                        self.refreshPane(id);
                    }
                } else if (ps.mode === 'vfs') {
                    // Normal VFS pane flow is rooted at the mounted Home view.
                    if (!ps.path || !self._isPathAllowed(ps.path)) {
                        self.goHome(id);
                    } else {
                        self.refreshPane(id);
                    }
                }
            });
            this.updateActivePaneHighlight();
            this.updateQuota();
        },

        showNotLoggedIn: function() {
            [this.leftPane, this.rightPane].forEach(function(paneEl) {
                if (!paneEl) return;
                var entries = paneEl.querySelector('.fm-pane-entries');
                if (entries) entries.innerHTML = '<div class="fm-empty">Not logged in.<br>Please log in first.</div>';
            });
        },

        getHomeRootPath: function() {
            var currentUser = '';
            try {
                if (window.userManager && typeof window.userManager.getEffectiveIdentity === 'function') {
                    var identity = window.userManager.getEffectiveIdentity();
                    currentUser = String((identity && identity.localUsername) || '').trim();
                } else if (window.userManager && typeof window.userManager.getCurrentUser === 'function') {
                    currentUser = String(window.userManager.getCurrentUser() || '').trim();
                }
            } catch (eCurrent) { /* ignore */ }
            try {
                if (window.storagePaths && typeof window.storagePaths.resolve === 'function') {
                    var resolved = window.storagePaths.resolve('home:/');
                    if (resolved && typeof resolved.backendPath === 'string' && resolved.backendPath) {
                        var resolvedPath = resolved.backendPath.replace(/^\/+/, '').replace(/\/+$/, '');
                        if (!currentUser) return resolvedPath;
                        var expectedHome = ('home/' + currentUser).replace(/\/+/g, '/').replace(/\/+$/, '');
                        if (resolvedPath === expectedHome || resolvedPath.indexOf(expectedHome + '/') === 0) {
                            return resolvedPath;
                        }
                    }
                }
            } catch (e) { /* ignore */ }
            var username = currentUser || (window.userManager ? window.userManager.getCurrentUser() : '');
            if (!username) return '';
            var user = window.userManager && typeof window.userManager.getUser === 'function'
                ? window.userManager.getUser(username)
                : null;
            var homePath = (user && user.homeDir) ? String(user.homeDir).replace(/^\//, '') : ('home/' + username);
            return homePath.replace(/\/+$/, '');
        },

        normalizePanePath: function(path) {
            return String(path || '')
                .replace(/\\/g, '/')
                .replace(/^\/+/, '')
                .replace(/\/{2,}/g, '/')
                .replace(/\/+$/, '')
                .trim();
        },

        getHomeRelativePath: function(path) {
            var normalized = this.normalizePanePath(path);
            if (!normalized) return '';
            if (normalized === '.trash') return '.trash';
            var homeRoot = this.getHomeRootPath();
            if (!homeRoot) return '';
            if (normalized === homeRoot) return '';
            if (normalized.indexOf(homeRoot + '/') === 0) {
                return normalized.slice(homeRoot.length + 1);
            }
            return '';
        },

        normalizePaneLocationInput: function(raw) {
            var value = String(raw || '').trim();
            if (!value) return '';
            if (/^main:\/public_html(?:\/|$)/i.test(value)) return value.replace(/^main:\//i, 'server:/');
            if (/^home:\/public_html(?:\/|$)/i.test(value)) return value.replace(/^home:\//i, 'server:/');
            if (/^remote:\//i.test(value)) return value.replace(/^remote:\//i, 'server:/');
            if (/^main:\//i.test(value)) return value.replace(/^main:\//i, 'home:/');
            return value;
        },

        getLegacyMainPublicHtmlServerPath: function(path) {
            var normalized = this.normalizePanePath(path);
            if (!normalized) return '';
            if (normalized === 'public_html' || normalized.indexOf('public_html/') === 0) {
                return normalized;
            }
            var homeRoot = this.getHomeRootPath();
            if (!homeRoot) return '';
            var legacyRoot = homeRoot + '/public_html';
            if (normalized === legacyRoot) return 'public_html';
            if (normalized.indexOf(legacyRoot + '/') === 0) {
                return 'public_html/' + normalized.slice(legacyRoot.length + 1);
            }
            return '';
        },

        isRemotePublicHtmlPath: function(path) {
            var normalized = this.normalizeServerPath(path);
            return normalized === 'public_html' ||
                normalized.indexOf('public_html/') === 0 ||
                /^~[^/]+\/public_html(?:\/|$)/i.test(normalized);
        },

        getServerListRequestOptions: function(dirPath, options) {
            var next = Object.assign({
                allowHttpFallback: true,
                wsTimeoutMs: 3000
            }, options || {});
            return next;
        },

        getServerUploadRequestOptions: function(dirPath, options) {
            var next = Object.assign({
                allowHttpFallback: true,
                forceHttp: true
            }, options || {});
            return next;
        },

        normalizeServerUploadDirPath: function(dirPath) {
            var normalized = this.normalizeServerPath(dirPath || '');
            if (!normalized) return '';
            var explicitMatch = normalized.match(/^~([^/]+)(?:\/(.*))?$/);
            if (!explicitMatch) return normalized;
            var owner = String(explicitMatch[1] || '').trim().toLowerCase();
            var rel = String(explicitMatch[2] || '').replace(/^\/+|\/+$/g, '');
            var currentLogin = '';
            try {
                if (window.loginManager && typeof window.loginManager.getUsername === 'function') {
                    currentLogin = String(window.loginManager.getUsername() || '').trim().toLowerCase();
                }
            } catch (_err) {
                currentLogin = '';
            }
            if (currentLogin && owner === currentLogin) {
                return rel;
            }
            throw new Error('Remote upload to another user home is not supported');
        },

        listServerDir: function(dirPath, showAll, options) {
            return window.serverFiles.listDir(dirPath, !!showAll, this.getServerListRequestOptions(dirPath, options));
        },

        uploadServerFile: function(filename, content, dirPath, options) {
            var uploadDir = this.normalizeServerUploadDirPath(dirPath);
            return window.serverFiles.uploadFile(filename, content, uploadDir, this.getServerUploadRequestOptions(dirPath, options));
        },

        formatPaneDisplayPath: function(paneState) {
            if (!paneState) return '';
            if (paneState.mode === 'server') {
                var serverPath = this.normalizePanePath(paneState.path);
                return 'remote:/' + serverPath;
            }
            if (paneState.mode === 'vfs') {
                var normalized = this.normalizePanePath(paneState.path);
                var legacyPublicHtmlPath = this.getLegacyMainPublicHtmlServerPath(normalized);
                if (legacyPublicHtmlPath) {
                    return 'remote:/' + legacyPublicHtmlPath;
                }
                if (normalized === '.trash') return 'main:/.trash';
                var relative = this.getHomeRelativePath(normalized);
                return 'main:/' + relative;
            }
            return 'device:/';
        },

        serializePaneLocation: function(paneState) {
            if (!paneState) return '';
            return this.formatPaneDisplayPath(paneState);
        },

        applySerializedPaneLocation: function(paneState, location) {
            if (!paneState || !location) return false;
            var raw = this.normalizePaneLocationInput(location);
            if (!raw) return false;

            if (/^device:\//i.test(raw)) {
                paneState.mode = 'local';
                paneState.path = '';
                return true;
            }

            if (/^server:\//i.test(raw)) {
                paneState.mode = 'server';
                paneState.path = this.canonicalizeServerBrowsePath(raw.replace(/^server:\//i, ''));
                return true;
            }

            if (/^home:\//i.test(raw)) {
                paneState.mode = 'vfs';
                var relative = this.normalizePanePath(raw.replace(/^home:\//i, ''));
                if (relative === '.trash') {
                    paneState.path = '.trash';
                    return true;
                }
                var homeRoot = this.getHomeRootPath();
                paneState.path = relative ? (homeRoot ? homeRoot + '/' + relative : relative) : homeRoot;
                return true;
            }

            var resolved = null;
            try {
                if (window.storagePaths && typeof window.storagePaths.resolve === 'function') {
                    resolved = window.storagePaths.resolve(raw, { allowHidden: true });
                }
            } catch (_resolveErr) {
                resolved = null;
            }
            if (resolved && resolved.backend === 'vfs') {
                paneState.mode = 'vfs';
                paneState.path = this.normalizePanePath(resolved.backendPath || '');
                return true;
            }
            if (resolved && resolved.backend === 'server') {
                paneState.mode = 'server';
                paneState.path = this.canonicalizeServerBrowsePath(resolved.backendPath || '');
                return true;
            }

            return false;
        },

        setPaneModeValue: function(paneId, mode) {
            var modeSel = this.panel ? this.panel.querySelector('.fm-pane-mode[data-pane="' + paneId + '"]') : null;
            if (!modeSel) return;
            modeSel.value = mode;
        },

        commitPathInput: function(paneId, rawValue) {
            var paneState = this.getPaneState(paneId);
            var paneMode = paneState && paneState.mode;
            if (!paneState) return;

            var raw = this.normalizePaneLocationInput(rawValue);
            if (!raw) {
                if (paneState.mode === 'local') {
                    this.updatePathDisplay(paneId, { force: true });
                    return;
                }
                if (paneState.mode === 'vfs') {
                    this.goHome(paneId);
                } else {
                    this.navigateTo(paneId, '');
                }
                return;
            }

            if (/^device:\//i.test(raw)) {
                paneState.mode = 'local';
                this.setPaneModeValue(paneId, 'local');
                this.renderLocalEntries(paneId);
                this.savePreferences();
                this.updatePathDisplay(paneId, { force: true });
                return;
            }

            var resolved = null;
            try {
                if (window.storagePaths && typeof window.storagePaths.resolve === 'function') {
                    resolved = window.storagePaths.resolve(raw, { allowHidden: true });
                }
            } catch (e) { /* ignore */ }

            if (resolved) {
                if (resolved.mountId === 'device') {
                    paneState.mode = 'local';
                    this.setPaneModeValue(paneId, 'local');
                    this.renderLocalEntries(paneId);
                    this.savePreferences();
                    this.updatePathDisplay(paneId, { force: true });
                    return;
                }

                if (resolved.mountId === 'server' || resolved.mountId === 'srv') {
                    paneState.mode = 'server';
                    this.setPaneModeValue(paneId, 'server');
                    this.navigateTo(paneId, resolved.backendPath || '');
                    return;
                }

                if (resolved.backend === 'vfs') {
                    var vfsPath = this.normalizePanePath(resolved.backendPath || this.getHomeRootPath());
                    var redirectedPublicHtmlPath = this.getLegacyMainPublicHtmlServerPath(vfsPath);
                    if (!this.isGoogleDrivePath(vfsPath) && redirectedPublicHtmlPath) {
                        paneState.mode = 'server';
                        this.setPaneModeValue(paneId, 'server');
                        this.navigateTo(paneId, redirectedPublicHtmlPath);
                        return;
                    }
                    paneState.mode = 'vfs';
                    this.setPaneModeValue(paneId, 'vfs');
                    if (!vfsPath || !this._isPathAllowed(vfsPath)) {
                        this.goHome(paneId);
                    } else {
                        this.navigateVfs(paneId, vfsPath);
                    }
                    return;
                }
            }

            if (paneState.mode === 'local') {
                this.updatePathDisplay(paneId, { force: true });
                return;
            }

            var normalized = this.normalizePanePath(raw);
            if (paneState.mode === 'server') {
                this.navigateTo(paneId, normalized);
                return;
            }

            if (!normalized || !this._isPathAllowed(normalized)) {
                this.goHome(paneId);
                return;
            }
            this.navigateVfs(paneId, normalized);
        },

        // ========================
        // NAVIGATION
        // ========================
        navigateTo: async function(paneId, dirPath) {
            this.closeContextMenu();
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'server') return;

            // Normalize path
            dirPath = this.canonicalizeServerBrowsePath((dirPath || '').replace(/\/+$/, ''));
            paneState.path = dirPath;
            this.updatePathDisplay(paneId);

            var paneEl = this.getPaneEl(paneId);
            var entriesEl = paneEl.querySelector('.fm-pane-entries');

            entriesEl.innerHTML = '<div class="fm-loading">Loading...</div>';

            try {
                var raw = await this.listServerDir(dirPath, false);
                var entries = this.cleanEntries(raw);
                entries = this.decorateServerEntries(entries, dirPath);
                entries = this.sortEntries(entries, paneState.sortField, paneState.sortAsc);
                paneState.entries = entries;
                paneState.cursorIndex = 0;
                paneState.selectedSet.clear();
                this.renderServerEntries(paneId);
                this.updateStatus(paneId);
                this.savePreferences();
            } catch (err) {
                if (err.message === 'NOT_LOGGED_IN') {
                    entriesEl.innerHTML = '<div class="fm-error">Not logged in.</div>';
                } else if (err.message === 'DIR_NOT_FOUND') {
                    entriesEl.innerHTML = '<div class="fm-error">Directory not found.</div>';
                } else {
                    entriesEl.innerHTML = '<div class="fm-error">Error: ' + err.message + '</div>';
                }
            }
        },

        cleanEntries: function(raw) {
            return raw.map(function(e) {
                var name = e.name;
                while (name.startsWith('./')) name = name.slice(2);
                return { name: name, size: e.size || 0, mtime: e.mtime || '', isDir: name.endsWith('/'),
                    mode: e.mode || '', owner: e.owner || '', group: e.group || '', perms: e.perms || '' };
            }).filter(function(e) {
                var n = e.name.replace(/\/$/g, '');
                return n !== '' && n !== '.' && n !== '..';
            });
        },

        decorateServerEntries: function(entries, dirPath) {
            var self = this;
            var normalizedDir = this.normalizeServerPath(dirPath || '');
            return (Array.isArray(entries) ? entries : []).map(function(entry) {
                var next = Object.assign({}, entry);
                var cleanName = String(next.name || '').replace(/\/$/g, '');
                next._serverFullPath = normalizedDir ? self.normalizeServerPath(normalizedDir + '/' + cleanName) : self.normalizeServerPath(cleanName);
                return next;
            });
        },

        navigateVfs: async function(paneId, dirPath) {
            this.closeContextMenu();
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'vfs') return;

            dirPath = (dirPath || '').replace(/\/+$/, '');
            var redirectedPublicHtmlPath = this.getLegacyMainPublicHtmlServerPath(dirPath);
            if (redirectedPublicHtmlPath) {
                paneState.mode = 'server';
                this.setPaneModeValue(paneId, 'server');
                this.navigateTo(paneId, redirectedPublicHtmlPath);
                return;
            }
            paneState.path = dirPath;
            this.updatePathDisplay(paneId);

            var paneEl = this.getPaneEl(paneId);
            var entriesEl = paneEl.querySelector('.fm-pane-entries');

            // Check if navigating into a locked vault directory (before cache check)
            if (dirPath && window.vaultManager) {
                try {
                    var targetVault = await window.vaultManager.getVaultForPath(dirPath);

                    if (targetVault && !window.vaultManager.isUnlocked(targetVault.id)) {
                        if (typeof window.vaultManager.attemptAutoUnlockFromLoginSecret === 'function') {
                            try {
                                await window.vaultManager.attemptAutoUnlockFromLoginSecret('file-manager-navigate');
                            } catch (autoUnlockErr) { /* ignore */ }
                        }
                        var suppressStartupPrompt = !!(window.loginManager &&
                            typeof window.loginManager.shouldSuppressSensitivePrompts === 'function' &&
                            window.loginManager.shouldSuppressSensitivePrompts());
                        if (!window.vaultManager.isUnlocked(targetVault.id) && suppressStartupPrompt) {
                            var startupParentDir = dirPath.lastIndexOf('/') > 0 ? dirPath.substring(0, dirPath.lastIndexOf('/')) : '';
                            this.navigateVfs(paneId, startupParentDir);
                            return;
                        }
                        if (!window.vaultManager.isUnlocked(targetVault.id)) {
                            var unlockResult = await window.showVaultUnlockDialog(targetVault.name);
                            if (!unlockResult) {
                                // Cancelled — go back up
                                var parentDir = dirPath.lastIndexOf('/') > 0 ? dirPath.substring(0, dirPath.lastIndexOf('/')) : '';
                                this.navigateVfs(paneId, parentDir);
                                return;
                            }
                            var unlocked = false;
                            try {
                                if (unlockResult.indexOf('RECOVERY:') === 0) {
                                    unlocked = await window.vaultManager.unlockWithRecovery(unlockResult.substring(9));
                                } else {
                                    unlocked = await window.vaultManager.unlockVaults(unlockResult);
                                }
                            } catch (unlockErr) {
                                if (window.showCustomAlert) await window.showCustomAlert('Unlock error: ' + unlockErr.message, { title: 'Unlock Failed', type: 'danger', icon: '\u274C' });
                                var parentDir3 = dirPath.lastIndexOf('/') > 0 ? dirPath.substring(0, dirPath.lastIndexOf('/')) : '';
                                this.navigateVfs(paneId, parentDir3);
                                return;
                            }
                            if (!unlocked) {
                                if (window.showCustomAlert) await window.showCustomAlert('Incorrect password or recovery key.', { title: 'Unlock Failed', type: 'danger', icon: '\u274C' });
                                var parentDir2 = dirPath.lastIndexOf('/') > 0 ? dirPath.substring(0, dirPath.lastIndexOf('/')) : '';
                                this.navigateVfs(paneId, parentDir2);
                                return;
                            }
                        }
                    }
                } catch (e) { /* getVaultForPath failed, proceed normally */ }
            }

            entriesEl.innerHTML = '<div class="fm-loading">Loading...</div>';

            try {
                var raw;
                var isTrashListing = (dirPath === '.trash');
                if (isTrashListing) {
                    // VFS trash listing: use listTrash() which includes vault trashed files
                    raw = await window.virtualFS.listTrash();
                } else {
                    raw = await window.virtualFS.list(dirPath);
                }
                // Resolve vault info for entries (for lock/unlock icons)
                var vaultList = [];
                if (window.vaultManager) {
                    try { vaultList = await window.vaultManager.listVaults(); } catch (e) {}
                }
                var entries = raw.map(function(m) {
                    var entry = {
                        name: m.isDir ? m.name + '/' : m.name,
                        size: m.size || 0,
                        mtime: m.modified ? new Date(m.modified).toISOString() : '',
                        isDir: !!m.isDir,
                        mode: m.mode !== undefined ? m.mode.toString(8) : '644',
                        owner: m.owner || 'user',
                        group: m.group || 'users',
                        perms: m.perms || '',
                        encryption: m.encryption || null,
                        compression: m.compression || null,
                        originalSize: m.originalSize || null,
                        vaultId: m.vaultId || null,
                        nativeGoogle: !!m.nativeGoogle,
                        webViewLink: m.webViewLink || '',
                        _vfsFullPath: m.path || null
                    };
                    // Preserve trash metadata and fix display name
                    if (isTrashListing) {
                        entry.trashedAt = m.trashedAt || null;
                        entry.trashedFrom = m.trashedFrom || null;
                        entry._wrappedKeyId = m._wrappedKeyId || null;
                        entry._trashIdbPath = m.path || null;  // actual IDB key for restore/delete
                        // Show original filename instead of trash-mangled name
                        if (m.trashedFrom) {
                            var origName = m.trashedFrom.split('/').pop() || m.name;
                            entry.name = origName;
                            entry._trashDisplayName = origName;
                        } else if (m.name) {
                            // Extract original name from trash format: name__timestamp_random
                            var dblUnder = m.name.indexOf('__');
                            if (dblUnder > 0) {
                                entry.name = m.name.substring(0, dblUnder);
                                entry._trashDisplayName = entry.name;
                            }
                        }
                        // Show trashed date as mtime
                        if (m.trashedAt) {
                            entry.mtime = new Date(m.trashedAt).toISOString();
                        }
                    }
                    // Check if this dir is a vault root
                    if (m.isDir) {
                        var entryPath = dirPath ? dirPath + '/' + m.name : m.name;
                        for (var v = 0; v < vaultList.length; v++) {
                            var vdp = (vaultList[v].dirPath || '').replace(/\/+/g, '/').replace(/^\//, '');
                            if (vdp === entryPath) {
                                entry._vault = vaultList[v];
                                entry._vaultLocked = vaultList[v].locked;
                                break;
                            }
                        }
                    }
                    return entry;
                });
                var normalizedDir = this.normalizePanePath(dirPath);
                var homeRoot = this.normalizePanePath(this.getHomeRootPath());
                if (homeRoot && normalizedDir === homeRoot) {
                    entries = entries.filter(function(entry) {
                        return String(entry && entry.name || '').replace(/\/$/g, '').toLowerCase() !== 'public_html';
                    });
                }
                // At VFS root, add .trash virtual directory if there are trashed items
                if (!dirPath && !isTrashListing) {
                    try {
                        var trashStats = await window.virtualFS.getTrashStats();
                        if (trashStats.count > 0) {
                            entries.unshift({
                                name: '.trash/',
                                size: trashStats.totalSize,
                                mtime: '',
                                isDir: true,
                                mode: '755',
                                owner: 'system',
                                group: 'users',
                                perms: 'drwxr-xr-x',
                                _isTrashDir: true,
                                _trashCount: trashStats.count
                            });
                        }
                    } catch (trashErr) { /* ignore */ }
                }
                entries = this.sortEntries(entries, paneState.sortField, paneState.sortAsc);
                paneState.entries = entries;
                paneState.cursorIndex = 0;
                paneState.selectedSet.clear();
                this.renderServerEntries(paneId);
                this.updateStatus(paneId);
                this.savePreferences();
            } catch (err) {
                var errorText = (err && err.message) ? err.message : String(err || 'Unknown error');
                entriesEl.innerHTML = '<div class="fm-error">Error: ' + errorText + '</div>';
            }
        },

        _isPathAllowed: function(path) {
            if (!window.userManager || !window.userManager.getCurrentUser()) return true;
            if (window.userManager.isAdmin()) return true;
            var normalized = this.normalizePanePath(path);
            if (normalized === '.trash') return true;
            try {
                if (window.virtualFS && typeof window.virtualFS.isProviderPath === 'function' && window.virtualFS.isProviderPath(normalized)) {
                    return true;
                }
            } catch (_providerErr) {}
            var homeRoot = this.getHomeRootPath();
            if (!homeRoot) return true;
            return normalized === homeRoot || normalized.indexOf(homeRoot + '/') === 0;
        },

        _navigatePane: function(paneId, path) {
            var paneState = this.getPaneState(paneId);
            if (paneState.mode === 'vfs' && !this._isPathAllowed(path)) {
                this.goHome(paneId);
                return;
            }
            if (paneState.mode === 'vfs') this.navigateVfs(paneId, path);
            else this.navigateTo(paneId, path);
        },

        resolveVfsFilePath: function(entry, paneId) {
            if (entry && entry._vfsFullPath) {
                return this.normalizePanePath(entry._vfsFullPath);
            }
            if (entry && entry._fullPath) {
                return this.normalizePanePath(entry._fullPath);
            }
            var paneState = this.getPaneState(paneId || this.state.activePane);
            var cleanName = (entry.name || '').replace(/\/$/g, '');
            return paneState && paneState.path ? paneState.path + '/' + cleanName : cleanName;
        },

        resolveCopySourcePath: function(entry, paneId, mode) {
            var normalizedMode = String(mode || '').toLowerCase();
            if (normalizedMode === 'vfs') {
                return this.resolveVfsFilePath(entry, paneId);
            }
            if (normalizedMode === 'server') {
                return this.resolveServerFilePath(entry, paneId);
            }
            return '';
        },

        goUp: function(paneId) {
            var paneState = this.getPaneState(paneId);
            if (paneState.mode === 'local') return;
            var path = paneState.path;
            if (!path || path === '/') { this._navigatePane(paneId, ''); return; }
            var parts = path.split('/').filter(Boolean);
            parts.pop();
            var parentPath = parts.join('/');
            // Check path restriction for VFS
            if (paneState.mode === 'vfs' && !this._isPathAllowed(parentPath)) {
                this.goHome(paneId);
                return;
            }
            this._navigatePane(paneId, parentPath);
        },

        reopenLocalPicker: function(paneId) {
            var paneState = this.getPaneState(paneId);
            if (!paneState || paneState.mode !== 'local') return;
            paneState.localFiles = [];
            paneState.selectedSet.clear();
            paneState.cursorIndex = 0;
            this.renderLocalEntries(paneId);
            this.triggerLocalFilePick(paneId);
        },

        goHome: function(paneId) {
            var homePath = this.getHomeRootPath();
            if (!homePath) return;
            var ps = this.getPaneState(paneId);
            // Switch to VFS mode if not already
            if (ps.mode !== 'vfs') {
                ps.mode = 'vfs';
                this.setPaneModeValue(paneId, 'vfs');
            }
            this.navigateVfs(paneId, homePath);
        },

        enterDirectory: function(paneId, dirName) {
            var paneState = this.getPaneState(paneId);
            var cleanName = dirName.replace(/\/$/g, '');
            var newPath = paneState.path ? paneState.path + '/' + cleanName : cleanName;
            this._navigatePane(paneId, newPath);
        },

        refreshPane: function(paneId) {
            var paneState = this.getPaneState(paneId);
            if (paneState.mode === 'server') {
                this.navigateTo(paneId, paneState.path);
            } else if (paneState.mode === 'vfs') {
                this.navigateVfs(paneId, paneState.path);
            } else {
                this.renderLocalEntries(paneId);
            }
        },

        refreshBothPanes: function() {
            this.refreshPane('left');
            this.refreshPane('right');
            this.updateQuota();
        },

        // ========================
        // RENDERING
        // ========================
        renderServerEntries: function(paneId) {
            var self = this;
            var paneState = this.getPaneState(paneId);
            var paneEl = this.getPaneEl(paneId);
            var entriesEl = paneEl.querySelector('.fm-pane-entries');
            entriesEl.innerHTML = '';

            // Remove old inline elements
            var oldInline = paneEl.querySelector('.fm-inline-input, .fm-inline-confirm');
            if (oldInline) oldInline.remove();

            if (paneState.entries.length === 0) {
                entriesEl.innerHTML = '<div class="fm-empty">Empty directory</div>';
                entriesEl.oncontextmenu = (function(pid) {
                    return function(e) {
                        e.preventDefault();
                        self.setActivePane(pid);
                        self.showContextMenu(e.clientX, e.clientY, { name: '', isDir: false, _emptySpace: true }, pid);
                    };
                })(paneId);
                this.updateStatus(paneId);
                return;
            }

            paneState.entries.forEach(function(entry, index) {
                var row = document.createElement('div');
                row.className = 'fm-file-row';
                if (entry.isDir) row.classList.add('is-dir');
                if (index === paneState.cursorIndex) row.classList.add('cursor');
                var cleanName = entry.name.replace(/\/$/g, '');
                if (paneState.selectedSet.has(cleanName)) row.classList.add('selected');

                var icon = document.createElement('span');
                icon.className = 'fm-col-icon';
                // Vault dirs show lock/unlock icon
                if (entry._vault) {
                    icon.textContent = entry._vaultLocked ? '\uD83D\uDD12' : '\uD83D\uDD13';
                } else if (entry.encryption === 'e2ee') {
                    icon.textContent = '\uD83D\uDD10';
                } else {
                    icon.textContent = entry.isDir ? '\uD83D\uDCC1' : '\uD83D\uDCC4';
                }

                var name = document.createElement('span');
                name.className = 'fm-col-name';
                name.textContent = cleanName;
                name.title = cleanName;

                var size = document.createElement('span');
                size.className = 'fm-col-size';
                size.textContent = entry.isDir ? '<DIR>' : self.formatSize(entry.size);

                var date = document.createElement('span');
                date.className = 'fm-col-date';
                date.textContent = entry.mtime ? self.formatDate(entry.mtime) : '';

                var permsCol = document.createElement('span');
                permsCol.className = 'fm-col-perms';
                permsCol.textContent = entry.perms || '';

                var ownerCol = document.createElement('span');
                ownerCol.className = 'fm-col-owner';
                ownerCol.textContent = entry.owner || '';

                row.appendChild(icon);
                row.appendChild(name);
                row.appendChild(size);
                row.appendChild(date);
                row.appendChild(permsCol);
                row.appendChild(ownerCol);

                row.addEventListener('click', function(e) {
                    if (e.ctrlKey) {
                        // Ctrl+click toggles selection
                        self.toggleSelectionAt(paneId, index);
                    }
                    self.setCursor(paneId, index);
                });
                row.addEventListener('dblclick', function() {
                    if (entry.isDir) {
                        self.enterDirectory(paneId, entry.name);
                    } else {
                        self.doView();
                    }
                });
                row.addEventListener('contextmenu', function(e) {
                    e.preventDefault();
                    e.stopPropagation();
                    self.setCursor(paneId, index);
                    self.setActivePane(paneId);
                    self.showContextMenu(e.clientX, e.clientY, entry, paneId);
                });

                // Enable drag for storage files (for dropping onto app windows)
                if (!entry.isDir && (paneState.mode === 'server' || paneState.mode === 'vfs')) {
                    row.setAttribute('draggable', 'true');
                    row.addEventListener('dragstart', (function(ent) {
                        return function(e) {
                            var backend = paneState.mode === 'vfs' ? 'vfs' : 'server';
                            var fullPath = backend === 'vfs'
                                ? self.resolveVfsFilePath(ent, paneId)
                                : self.resolveServerFilePath(ent, paneId);
                            var canonicalPath = (typeof window.canonicalizeStorageBackendPath === 'function')
                                ? (window.canonicalizeStorageBackendPath(backend, fullPath) || '')
                                : '';
                            if (canonicalPath) {
                                e.dataTransfer.setData('application/x-coc-storage-file', canonicalPath);
                                e.dataTransfer.setData('text/plain', canonicalPath);
                            } else {
                                e.dataTransfer.setData('text/plain', fullPath);
                            }
                            if (backend === 'server') {
                                e.dataTransfer.setData('application/x-coc-server-file', fullPath);
                            }
                            e.dataTransfer.effectAllowed = 'copy';
                        };
                    })(entry));
                }

                entriesEl.appendChild(row);
            });

            // Empty-space right-click handler (rows stop propagation, so this only fires on empty space)
            entriesEl.oncontextmenu = (function(pid) {
                return function(e) {
                    e.preventDefault();
                    self.setActivePane(pid);
                    // Show context menu with a dummy entry (no specific file selected)
                    self.showContextMenu(e.clientX, e.clientY, { name: '', isDir: false, _emptySpace: true }, pid);
                };
            })(paneId);

            // Setup drag-and-drop on entries area
            this.setupDragDrop(paneId, entriesEl);
            this.updateStatus(paneId);
        },

        renderLocalEntries: function(paneId) {
            var self = this;
            var paneState = this.getPaneState(paneId);
            var paneEl = this.getPaneEl(paneId);
            var entriesEl = paneEl.querySelector('.fm-pane-entries');
            entriesEl.innerHTML = '';

            if (paneState.localFiles.length === 0) {
                var dropzone = document.createElement('div');
                dropzone.className = 'fm-local-dropzone';
                dropzone.innerHTML = 'Drop files here<br>or click to add';
                var addBtn = document.createElement('button');
                addBtn.className = 'fm-local-add-btn';
                addBtn.textContent = 'Add Files...';
                addBtn.addEventListener('click', function() { self.triggerLocalFilePick(paneId); });
                dropzone.appendChild(addBtn);
                entriesEl.appendChild(dropzone);
            } else {
                paneState.localFiles.forEach(function(file, index) {
                    var row = document.createElement('div');
                    row.className = 'fm-file-row';
                    if (index === paneState.cursorIndex) row.classList.add('cursor');
                    var cleanName = file.name;
                    if (paneState.selectedSet.has(cleanName)) row.classList.add('selected');

                    var icon = document.createElement('span');
                    icon.className = 'fm-col-icon';
                    icon.textContent = '\uD83D\uDCC4';

                    var name = document.createElement('span');
                    name.className = 'fm-col-name';
                    name.textContent = cleanName;
                    name.title = cleanName;

                    var size = document.createElement('span');
                    size.className = 'fm-col-size';
                    size.textContent = self.formatSize(file.size);

                    var date = document.createElement('span');
                    date.className = 'fm-col-date';
                    date.textContent = file.lastModified ? self.formatDate(new Date(file.lastModified).toISOString()) : '';

                    row.appendChild(icon);
                    row.appendChild(name);
                    row.appendChild(size);
                    row.appendChild(date);

                    row.addEventListener('click', function(e) {
                        if (e.ctrlKey) self.toggleSelectionAt(paneId, index);
                        self.setCursor(paneId, index);
                    });
                    row.addEventListener('contextmenu', function(e) {
                        e.preventDefault();
                        e.stopPropagation();
                        self.setCursor(paneId, index);
                        self.setActivePane(paneId);
                        self.showContextMenu(e.clientX, e.clientY, { name: file.name, isDir: false, _localFile: file }, paneId);
                    });

                    entriesEl.appendChild(row);
                });
            }

            this.setupDragDrop(paneId, entriesEl);
            this.updateStatus(paneId);
            this.updatePathDisplay(paneId);
        },

        setupDragDrop: function(paneId, entriesEl) {
            var self = this;
            entriesEl.addEventListener('dragover', function(e) {
                e.preventDefault();
                e.stopPropagation();
                var dropzone = entriesEl.querySelector('.fm-local-dropzone') || entriesEl;
                dropzone.classList.add('dragover');
            });
            entriesEl.addEventListener('dragleave', function(e) {
                e.preventDefault();
                var dropzone = entriesEl.querySelector('.fm-local-dropzone') || entriesEl;
                dropzone.classList.remove('dragover');
            });
            entriesEl.addEventListener('drop', function(e) {
                e.preventDefault();
                e.stopPropagation();
                var dropzone = entriesEl.querySelector('.fm-local-dropzone') || entriesEl;
                dropzone.classList.remove('dragover');
                if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    var pState = self.getPaneState(paneId);
                    if (pState.mode === 'local') {
                        self.addLocalFiles(paneId, Array.from(e.dataTransfer.files));
                    } else {
                        // Dropping onto server pane -> upload directly
                        self.uploadDroppedFiles(paneId, Array.from(e.dataTransfer.files));
                    }
                }
            });
        },

        updateStatus: function(paneId) {
            var paneState = this.getPaneState(paneId);
            var paneEl = this.getPaneEl(paneId);
            var statusEl = paneEl.querySelector('.fm-pane-status');
            if (!statusEl) return;

            if (paneState.mode === 'local') {
                var totalSize = paneState.localFiles.reduce(function(sum, f) { return sum + f.size; }, 0);
                statusEl.textContent = paneState.localFiles.length + ' file(s), ' + this.formatSize(totalSize);
            } else {
                var files = paneState.entries.filter(function(e) { return !e.isDir; });
                var dirs = paneState.entries.filter(function(e) { return e.isDir; });
                var totalBytes = files.reduce(function(sum, e) { return sum + e.size; }, 0);
                var sel = paneState.selectedSet.size;
                var text = dirs.length + ' dir(s), ' + files.length + ' file(s), ' + this.formatSize(totalBytes);
                if (sel > 0) text = sel + ' selected | ' + text;
                statusEl.textContent = text;
            }
        },

        updatePathDisplay: function(paneId) {
            var paneState = this.getPaneState(paneId);
            var paneEl = this.getPaneEl(paneId);
            var pathInput = paneEl.querySelector('.fm-path-input');
            this.setPaneModeValue(paneId, paneState ? paneState.mode : '');
            if (pathInput) {
                var options = arguments[1] || null;
                if (!options || !options.force) {
                    if (document.activeElement === pathInput) return;
                }
                pathInput.value = this.formatPaneDisplayPath(paneState);
            }
        },

        updateActivePaneHighlight: function() {
            if (this.leftPane) this.leftPane.classList.toggle('active', this.state.activePane === 'left');
            if (this.rightPane) this.rightPane.classList.toggle('active', this.state.activePane === 'right');
        },

        updateQuota: async function() {
            var quotaEl = this.panel.querySelector('.fm-quota-display');
            if (!quotaEl) return;
            try {
                var q = await window.serverFiles.checkQuota();
                quotaEl.textContent = 'Quota: ' + this.formatSize(q.usage) + ' / ' + this.formatSize(q.quota);
            } catch (e) {
                quotaEl.textContent = '';
            }
        },

        // ========================
        // CURSOR & SELECTION
        // ========================
        setCursor: function(paneId, index) {
            var paneState = this.getPaneState(paneId);
            var entries = paneState.mode !== 'local' ? paneState.entries : paneState.localFiles;
            if (index < 0) index = 0;
            if (index >= entries.length) index = entries.length - 1;
            if (index < 0) return;
            paneState.cursorIndex = index;

            var paneEl = this.getPaneEl(paneId);
            var rows = paneEl.querySelectorAll('.fm-file-row');
            rows.forEach(function(r, i) { r.classList.toggle('cursor', i === index); });

            // Scroll into view
            if (rows[index]) rows[index].scrollIntoView({ block: 'nearest' });
        },

        moveCursor: function(paneId, delta) {
            var paneState = this.getPaneState(paneId);
            this.setCursor(paneId, paneState.cursorIndex + delta);
        },

        toggleSelectionAt: function(paneId, index) {
            var paneState = this.getPaneState(paneId);
            var entries = paneState.mode !== 'local' ? paneState.entries : paneState.localFiles;
            if (index < 0 || index >= entries.length) return;
            var entry = entries[index];
            var name = paneState.mode !== 'local' ? entry.name.replace(/\/$/g, '') : entry.name;
            if (paneState.selectedSet.has(name)) {
                paneState.selectedSet.delete(name);
            } else {
                paneState.selectedSet.add(name);
            }
            var paneEl = this.getPaneEl(paneId);
            var rows = paneEl.querySelectorAll('.fm-file-row');
            if (rows[index]) rows[index].classList.toggle('selected', paneState.selectedSet.has(name));
            this.updateStatus(paneId);
        },

        toggleSelection: function(paneId) {
            var paneState = this.getPaneState(paneId);
            this.toggleSelectionAt(paneId, paneState.cursorIndex);
        },

        selectAll: function(paneId) {
            var paneState = this.getPaneState(paneId);
            var entries = paneState.mode !== 'local' ? paneState.entries : paneState.localFiles;
            paneState.selectedSet.clear();
            entries.forEach(function(e) {
                var name = paneState.mode !== 'local' ? e.name.replace(/\/$/g, '') : e.name;
                paneState.selectedSet.add(name);
            });
            this.renderPane(paneId);
        },

        getSelectedEntries: function(paneId) {
            var paneState = this.getPaneState(paneId);
            var entries = paneState.mode !== 'local' ? paneState.entries : paneState.localFiles;
            if (paneState.selectedSet.size > 0) {
                return entries.filter(function(e) {
                    var name = paneState.mode !== 'local' ? e.name.replace(/\/$/g, '') : e.name;
                    return paneState.selectedSet.has(name);
                });
            }
            // No selection: use cursor entry
            if (entries.length > 0 && paneState.cursorIndex >= 0 && paneState.cursorIndex < entries.length) {
                return [entries[paneState.cursorIndex]];
            }
            return [];
        },

        renderPane: function(paneId) {
            var paneState = this.getPaneState(paneId);
            if (paneState.mode === 'local') {
                this.renderLocalEntries(paneId);
            } else {
                this.renderServerEntries(paneId);
            }
        },

        // ========================
        // SORTING
        // ========================
        sortEntries: function(entries, field, asc) {
            return entries.slice().sort(function(a, b) {
                // Directories first
                if (a.isDir && !b.isDir) return -1;
                if (!a.isDir && b.isDir) return 1;

                var va, vb;
                if (field === 'name') {
                    va = a.name.replace(/\/$/g, '').toLowerCase();
                    vb = b.name.replace(/\/$/g, '').toLowerCase();
                    return asc ? va.localeCompare(vb) : vb.localeCompare(va);
                } else if (field === 'size') {
                    va = a.size || 0; vb = b.size || 0;
                } else if (field === 'mtime') {
                    va = a.mtime || ''; vb = b.mtime || '';
                    return asc ? va.localeCompare(vb) : vb.localeCompare(va);
                } else if (field === 'perms') {
                    va = a.perms || ''; vb = b.perms || '';
                    return asc ? va.localeCompare(vb) : vb.localeCompare(va);
                } else if (field === 'owner') {
                    va = (a.owner || '').toLowerCase(); vb = (b.owner || '').toLowerCase();
                    return asc ? va.localeCompare(vb) : vb.localeCompare(va);
                } else {
                    return 0;
                }
                return asc ? va - vb : vb - va;
            });
        },

        toggleSort: function(paneId, field) {
            var paneState = this.getPaneState(paneId);
            if (paneState.sortField === field) {
                paneState.sortAsc = !paneState.sortAsc;
            } else {
                paneState.sortField = field;
                paneState.sortAsc = true;
            }
            if (paneState.mode !== 'local') {
                paneState.entries = this.sortEntries(paneState.entries, paneState.sortField, paneState.sortAsc);
                this.renderServerEntries(paneId);
            }
        },

        // ========================
        // FILE OPERATIONS
        // ========================
        handleFnKey: function(fn) {
            switch (fn) {
                case 3: this.doView(); break;
                case 5: this.doCopy(); break;
                case 6: this.doMoveRename(); break;
                case 7: this.doMkdir(); break;
                case 8: this.doDelete(); break;
            }
        },

        // F3 View
        doView: function() {
            var self = this;
            var paneId = this.state.activePane;
            var paneState = this.getPaneState(paneId);
            if (paneState.mode === 'local') return;
            var entries = this.getSelectedEntries(paneId);
            if (entries.length === 0 || entries[0].isDir) return;

            var entry = entries[0];
            if (paneState.mode === 'vfs' && entry.nativeGoogle && entry.webViewLink) {
                window.open(entry.webViewLink, '_blank');
                return;
            }
            var fullPath = paneState.mode === 'vfs'
                ? this.resolveVfsFilePath(entry, paneId)
                : this.resolveServerFilePath(entry, paneId);
            var inferredApp = this.inferOpenApp(fullPath);
            if (inferredApp === 'media') {
                this.openInMediaPlayer(entry, paneId);
                return;
            }
            if (inferredApp === 'pdf') {
                this.openInPdfReader(entry, paneId);
                return;
            }

            if (paneState.mode === 'vfs') {
                var vfsPath = fullPath;
                window.virtualFS.read(vfsPath).then(function(result) {
                    var data = result.data;
                    if (typeof data === 'string') {
                        var w = window.open('', '_blank');
                        if (w) {
                            w.document.write('<pre style="font-family:Consolas,monospace;white-space:pre-wrap;padding:10px;">' + self.escapeHtml(data) + '</pre>');
                            w.document.title = entry.name;
                        }
                        return;
                    }
                    if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
                        try {
                            var text = new TextDecoder('utf-8').decode(data instanceof Uint8Array ? data : new Uint8Array(data));
                            var wText = window.open('', '_blank');
                            if (wText) {
                                wText.document.write('<pre style="font-family:Consolas,monospace;white-space:pre-wrap;padding:10px;">' + self.escapeHtml(text) + '</pre>');
                                wText.document.title = entry.name;
                            }
                            return;
                        } catch (_decodeErr) {
                            // Fall through to blob open for binary content.
                        }
                    }
                    return self.readVfsBlob(vfsPath, self.inferMimeFromPath(entry.name)).then(function (blobResult) {
                        var blob = blobResult.blob;
                        if (!(blob instanceof Blob)) {
                            throw new Error('Invalid VFS blob data');
                        }
                        var url = URL.createObjectURL(blob);
                        window.open(url, '_blank');
                    });
                }).catch(function(err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Error: ' + err.message, '#f44336', 'white', 3000);
                });
                return;
            }

            var filePath = this.resolveServerFilePath(entry, paneId);

            // Download and open
            if (imageExts.indexOf(ext) !== -1) {
                window.serverFiles.downloadFile(filePath, { responseType: 'blob' }).then(function(result) {
                    var mimeMap = { jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', gif:'image/gif', webp:'image/webp', avif:'image/avif', bmp:'image/bmp', svg:'image/svg+xml' };
                    var mime = mimeMap[ext] || 'application/octet-stream';
                    var blob = result.blob instanceof Blob ? result.blob : new Blob([result.blob || []], { type: mime });
                    if (!blob.type && mime) {
                        blob = new Blob([blob], { type: mime });
                    }
                    var url = URL.createObjectURL(blob);
                    window.open(url, '_blank');
                    if (typeof window.recordRecentServerDocument === 'function') {
                        window.recordRecentServerDocument(filePath, {
                            action: 'open',
                            app: 'viewer',
                            source: 'file-manager'
                        });
                    }
                }).catch(function(err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Error: ' + err.message, '#f44336', 'white', 3000);
                });
                return;
            }

            window.serverFiles.downloadFile(filePath).then(function(result) {
                var ext = entry.name.split('.').pop().toLowerCase();
                // Text file - try to decode and show
                try {
                    var text = decodeURIComponent(escape(atob(result.content)));
                    // Open in a simple viewer window
                    var w = window.open('', '_blank');
                    if (w) {
                        w.document.write('<pre style="font-family:Consolas,monospace;white-space:pre-wrap;padding:10px;">' + self.escapeHtml(text) + '</pre>');
                        w.document.title = entry.name;
                    }
                } catch (e) {
                    // Binary file - download
                    var byteChars2 = atob(result.content);
                    var byteArr2 = new Uint8Array(byteChars2.length);
                    for (var j = 0; j < byteChars2.length; j++) byteArr2[j] = byteChars2.charCodeAt(j);
                    var blob2 = new Blob([byteArr2]);
                    var url2 = URL.createObjectURL(blob2);
                    window.open(url2, '_blank');
                }
                if (typeof window.recordRecentServerDocument === 'function') {
                    window.recordRecentServerDocument(filePath, {
                        action: 'open',
                        app: 'viewer',
                        source: 'file-manager'
                    });
                }
            }).catch(function(err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Error: ' + err.message, '#f44336', 'white', 3000);
            });
        },

        escapeHtml: function(text) {
            var div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        },

        // F5 Copy
        doCopy: async function() {
            var srcId = this.state.activePane;
            var dstId = srcId === 'left' ? 'right' : 'left';
            var srcState = this.getPaneState(srcId);
            var dstState = this.getPaneState(dstId);
            var selected = this.getSelectedEntries(srcId);
            if (selected.length === 0) return;

            // Filter out directories for now
            var files = selected.filter(function(e) { return !e.isDir; });
            if (files.length === 0) {
                if (window.showExperienceNotification) window.showExperienceNotification('Cannot copy directories (files only)', '#FF9800', 'white', 3000);
                return;
            }

            this.state.operationCancelled = false;
            this.state.copyFailed = false;
            this.state.copyOperationId = 'file-copy-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
            this.showProgress('Copying ' + files.length + ' file(s)...');
            this.reportCopyPhase('queued', {
                sourceMode: srcState.mode,
                destinationMode: dstState.mode,
                count: files.length,
                bytes: files.reduce(function(total, file) { return total + Math.max(0, Number(file && file.size) || 0); }, 0)
            });
            this.reportCopyPhase('dispatch', {
                sourceMode: srcState.mode,
                destinationMode: dstState.mode,
                count: files.length,
                bytes: files.reduce(function(total, file) { return total + Math.max(0, Number(file && file.size) || 0); }, 0)
            });
            this.logDiagnostic('copy-dispatch', {
                sourceMode: srcState.mode,
                destinationMode: dstState.mode,
                sourcePath: srcState.path || '',
                destinationPath: dstState.path || '',
                count: files.length,
                names: files.map(function(file) { return file && file.name ? String(file.name).replace(/\/$/g, '') : ''; })
            });

            try {
                var sm = srcState.mode, dm = dstState.mode;
                if (sm === 'server' && dm === 'server') {
                    await this.copyServerToServer(files, srcState.path, dstState.path, dstState);
                } else if (sm === 'local' && dm === 'server') {
                    await this.copyLocalToServer(files, dstState.path, dstState);
                } else if (sm === 'server' && dm === 'local') {
                    await this.copyServerToLocal(files, srcState.path);
                } else if (sm === 'vfs' && dm === 'vfs') {
                    await this.copyVfsToVfs(files, srcState.path, dstState.path);
                } else if (sm === 'server' && dm === 'vfs') {
                    await this.copyServerToVfs(files, srcState.path, dstState.path);
                } else if (sm === 'vfs' && dm === 'server') {
                    await this.copyVfsToServer(files, srcState.path, dstState.path);
                } else if (sm === 'vfs' && dm === 'local') {
                    await this.copyVfsToLocal(files, srcState.path);
                } else if (sm === 'local' && dm === 'vfs') {
                    await this.copyLocalToVfs(files, dstState.path, dstState);
                }
                this.reportCopyPhase(this.state.operationCancelled ? 'cancelled' : 'completed', {
                    sourceMode: sm,
                    destinationMode: dm,
                    count: files.length
                });
            } catch (err) {
                if (this.state.operationCancelled || String(err && (err.code || err.message) || '') === 'UPLOAD_ABORTED') {
                    this.reportCopyPhase('cancelled', {
                        sourceMode: srcState.mode,
                        destinationMode: dstState.mode,
                        count: files.length,
                        code: 'UPLOAD_ABORTED'
                    });
                    this.hideProgress();
                    return;
                }
                this.logDiagnostic('copy-error', {
                    sourceMode: srcState.mode,
                    destinationMode: dstState.mode,
                    sourcePath: srcState.path || '',
                    destinationPath: dstState.path || '',
                    message: err && err.message ? err.message : String(err || 'unknown')
                });
                this.reportCopyPhase('failed', {
                    sourceMode: srcState.mode,
                    destinationMode: dstState.mode,
                    count: files.length,
                    code: err && (err.code || err.message) ? (err.code || err.message) : 'unknown'
                });
                this.showCopyError(err);
                if (window.showExperienceNotification) window.showExperienceNotification('Copy error: ' + (err && err.message ? err.message : 'Unknown error'), '#f44336', 'white', 5000);
            }

            if (!this.state.copyFailed) this.hideProgress();
            // Refresh destination
            this.refreshPane(dstId);
            this.updateQuota();
        },

        copyServerToServer: async function(files, srcDir, dstDir, dstState) {
            var overwriteAll = false;
            for (var i = 0; i < files.length; i++) {
                if (this.state.operationCancelled) break;
                var entry = files[i];
                var displayName = entry.name.replace(/\/$/g, '');
                this.updateProgress(i + 1, files.length, displayName);
                var overwrite = false;

                // Check if exists in destination
                if (dstState.entries) {
                    var exists = dstState.entries.some(function(e) { return e.name.replace(/\/$/g, '') === displayName; });
                    if (exists) {
                        if (overwriteAll) {
                            overwrite = true;
                        } else {
                            var answer = await this.askOverwrite(displayName);
                            if (answer === 'skip') continue;
                            if (answer === 'cancel') break;
                            if (answer === 'all') overwriteAll = true;
                            overwrite = answer === 'yes' || answer === 'all';
                        }
                    }
                }

                var srcPath = this.resolveCopySourcePath(entry, this.state.activePane, 'server');
                if (!srcPath) throw new Error('Could not resolve source path for ' + displayName);
                var dstPath = dstDir ? dstDir + '/' + displayName : displayName;
                this.reportCopyPhase('server-copy-start', { sourceMode: 'server', destinationMode: 'server', count: 1, bytes: entry.size });
                if (typeof window.serverFiles.copyFile === 'function') {
                    await window.serverFiles.copyFile(srcPath, dstPath, {
                        overwrite: overwrite,
                        filePriority: 'critical',
                        fileOrigin: 'file-manager:copy',
                        fileDeadlineMs: 120000,
                        maxRetries: 4
                    });
                } else {
                    if (overwrite) await window.serverFiles.deleteFile(dstPath);
                    var downloaded = await window.serverFiles.downloadFile(srcPath);
                    await this.uploadServerFile(downloaded.filename, downloaded.content, dstDir);
                }
            }
        },

        copyLocalToServer: async function(files, dstDir, dstState) {
            var overwriteAll = false;
            for (var i = 0; i < files.length; i++) {
                if (this.state.operationCancelled) break;
                var file = files[i];
                var self = this;
                var totalBytes = Math.max(0, Number(file && file.size) || 0);
                this.updateUploadProgress(i, files.length, file.name, 0, totalBytes, 'starting');

                // Check if exists
                if (!overwriteAll && dstState.entries) {
                    var exists = dstState.entries.some(function(e) { return e.name.replace(/\/$/g, '') === file.name; });
                    if (exists) {
                        var answer = await this.askOverwrite(file.name);
                        if (answer === 'skip') continue;
                        if (answer === 'cancel') break;
                        if (answer === 'all') overwriteAll = true;
                    }
                }

                // Send the browser File directly so large payloads stay off the UI thread.
                this.reportCopyPhase('upload-start', { sourceMode: 'local', destinationMode: 'server', count: 1, bytes: totalBytes });
                await this.uploadServerFile(file.name, file, dstDir, {
                    filePriority: 'critical',
                    fileOrigin: 'file-manager:copy-local-to-server',
                    fileDeadlineMs: 120000,
                    httpTimeoutMs: 15000,
                    maxRetries: 1,
                    forceHttp: true,
                    foreground: true,
                    operationId: this.state.copyOperationId,
                    onOperationPhase: function(phase, phaseDetails) {
                        self.reportCopyPhase(phase, Object.assign({
                            sourceMode: 'local',
                            destinationMode: 'server',
                            count: 1,
                            bytes: totalBytes
                        }, phaseDetails || {}));
                    },
                    onProgress: function(progress) {
                        self.updateUploadProgress(
                            i,
                            files.length,
                            file.name,
                            progress && typeof progress.loaded !== 'undefined' ? progress.loaded : totalBytes,
                            progress && typeof progress.total !== 'undefined' ? progress.total : totalBytes,
                            progress && progress.state,
                            progress
                        );
                    }
                });
                this.updateUploadProgress(i, files.length, file.name, totalBytes, totalBytes, 'done');
            }
        },

        copyServerToLocal: async function(files, srcDir) {
            for (var i = 0; i < files.length; i++) {
                if (this.state.operationCancelled) break;
                var entry = files[i];
                var displayName = entry.name.replace(/\/$/g, '');
                var self = this;
                var totalBytes = Math.max(0, Number(entry && entry.size) || 0);
                this.updateUploadProgress(i, files.length, displayName, 0, totalBytes, 'starting');

                var srcPath = this.resolveCopySourcePath(entry, this.state.activePane, 'server');
                if (!srcPath) throw new Error('Could not resolve source path for ' + displayName);
                var localHandle = null;
                if (typeof showSaveFilePicker === 'function') {
                    try {
                        localHandle = await showSaveFilePicker({ suggestedName: displayName });
                    } catch (pickerErr) {
                        if (pickerErr && pickerErr.name === 'AbortError') {
                            continue;
                        }
                        localHandle = null;
                    }
                }
                var downloaded = await window.serverFiles.downloadFile(srcPath, {
                    responseType: 'blob',
                    onProgress: function(progress) {
                        self.updateUploadProgress(
                            i,
                            files.length,
                            displayName,
                            progress && typeof progress.loaded !== 'undefined' ? progress.loaded : totalBytes,
                            progress && typeof progress.total !== 'undefined' ? progress.total : totalBytes,
                            progress && progress.state
                        );
                    }
                });
                var blob = downloaded.blob instanceof Blob ? downloaded.blob : new Blob([downloaded.blob || []]);
                var saveName = downloaded.filename || displayName;
                if (localHandle && typeof localHandle.createWritable === 'function') {
                    var writable = await localHandle.createWritable();
                    await writable.write(blob);
                    await writable.close();
                } else if (typeof window.saveFileLocally === 'function') {
                    await window.saveFileLocally(saveName, blob);
                } else {
                    var url = URL.createObjectURL(blob);
                    var a = document.createElement('a');
                    a.href = url;
                    a.download = saveName;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                }
                this.updateUploadProgress(i, files.length, displayName, blob.size || totalBytes, blob.size || totalBytes, 'done');
            }
        },

        // VFS copy helpers
        copyVfsToVfs: async function(files, srcDir, dstDir) {
            for (var i = 0; i < files.length; i++) {
                if (this.state.operationCancelled) break;
                var displayName = files[i].name.replace(/\/$/g, '');
                this.updateProgress(i + 1, files.length, displayName);
                var srcPath = this.resolveCopySourcePath(files[i], this.state.activePane, 'vfs');
                if (!srcPath) throw new Error('Could not resolve source path for ' + displayName);
                var dstPath = dstDir ? dstDir + '/' + displayName : displayName;
                var result = await window.virtualFS.read(srcPath);
                await window.virtualFS.write(dstPath, result.data, 'file-manager', result.metadata.mimeType);
            }
        },

        copyServerToVfs: async function(files, srcDir, dstDir) {
            for (var i = 0; i < files.length; i++) {
                if (this.state.operationCancelled) break;
                var displayName = files[i].name.replace(/\/$/g, '');
                var self = this;
                var totalBytes = Math.max(0, Number(files[i] && files[i].size) || 0);
                this.updateUploadProgress(i, files.length, displayName, 0, totalBytes, 'starting');
                var srcPath = this.resolveCopySourcePath(files[i], this.state.activePane, 'server');
                if (!srcPath) throw new Error('Could not resolve source path for ' + displayName);
                var dstPath = dstDir ? dstDir + '/' + displayName : displayName;
                this.logDiagnostic('copy-server-to-home-file', {
                    name: displayName,
                    srcPath: srcPath,
                    dstPath: dstPath,
                    size: totalBytes
                });
                var downloaded = await window.serverFiles.downloadFile(srcPath, {
                    responseType: 'blob',
                    forceHttp: true,
                    allowHttpFallback: true,
                    onProgress: function(progress) {
                        self.updateUploadProgress(
                            i,
                            files.length,
                            displayName,
                            progress && typeof progress.loaded !== 'undefined' ? progress.loaded : totalBytes,
                            progress && typeof progress.total !== 'undefined' ? progress.total : totalBytes,
                            progress && progress.state
                        );
                    }
                });
                var blob = downloaded && downloaded.blob instanceof Blob
                    ? downloaded.blob
                    : new Blob([downloaded && downloaded.data ? downloaded.data : []], {
                        type: self.inferMimeFromPath(displayName)
                    });
                await window.virtualFS.write(dstPath, blob, 'file-manager', blob.type || self.inferMimeFromPath(displayName));
                this.logDiagnostic('copy-server-to-home-done', {
                    name: displayName,
                    srcPath: srcPath,
                    dstPath: dstPath,
                    bytes: blob.size || totalBytes
                });
                this.updateUploadProgress(i, files.length, displayName, blob.size || totalBytes, blob.size || totalBytes, 'done');
            }
        },

        copyVfsToServer: async function(files, srcDir, dstDir) {
            for (var i = 0; i < files.length; i++) {
                if (this.state.operationCancelled) break;
                var displayName = files[i].name.replace(/\/$/g, '');
                var self = this;
                var declaredSize = Math.max(0, Number(files[i] && files[i].size) || 0);
                this.updateUploadProgress(i, files.length, displayName, 0, declaredSize, 'reading');
                var srcPath = this.resolveCopySourcePath(files[i], this.state.activePane, 'vfs');
                if (!srcPath) throw new Error('Could not resolve source path for ' + displayName);
                this.reportCopyPhase('read-start', { sourceMode: 'vfs', destinationMode: 'server', count: 1, bytes: declaredSize });
                var blobResult = await this.readVfsBlobForCopy(srcPath, this.inferMimeFromPath(displayName));
                var blob = blobResult && blobResult.blob instanceof Blob
                    ? blobResult.blob
                    : new Blob([], { type: this.inferMimeFromPath(displayName) });
                if (declaredSize > 0 && blob.size === 0) {
                    throw new Error('VFS_READ_EMPTY: ' + displayName);
                }
                var totalBytes = Math.max(declaredSize, Number(blob.size) || 0);
                this.reportCopyPhase('upload-start', { sourceMode: 'vfs', destinationMode: 'server', count: 1, bytes: totalBytes });
                await this.uploadServerFile(displayName, blob, dstDir, {
                    filePriority: 'critical',
                    fileOrigin: 'file-manager:copy-main-to-remote',
                    fileDeadlineMs: 120000,
                    httpTimeoutMs: 45000,
                    maxRetries: 5,
                    forceHttp: true,
                    onProgress: function(progress) {
                        self.updateUploadProgress(
                            i,
                            files.length,
                            displayName,
                            progress && typeof progress.loaded !== 'undefined' ? progress.loaded : totalBytes,
                            progress && typeof progress.total !== 'undefined' ? progress.total : totalBytes,
                            progress && progress.state,
                            progress
                        );
                    }
                });
                this.updateUploadProgress(i, files.length, displayName, totalBytes, totalBytes, 'done');
            }
        },

        copyVfsToLocal: async function(files, srcDir) {
            for (var i = 0; i < files.length; i++) {
                if (this.state.operationCancelled) break;
                var displayName = files[i].name.replace(/\/$/g, '');
                this.updateProgress(i + 1, files.length, displayName);
                var srcPath = this.resolveCopySourcePath(files[i], this.state.activePane, 'vfs');
                if (!srcPath) throw new Error('Could not resolve source path for ' + displayName);
                var declaredSize = Math.max(0, Number(files[i] && files[i].size) || 0);
                if (declaredSize > 64 * 1024 * 1024) {
                    await this.ensureMirroredPathFlushed(srcPath, {
                        route: 'copyVfsToLocal',
                        size: declaredSize
                    });
                }
                var directUrl = this.getHomeDirectFileUrl(srcPath);
                var url = directUrl;
                if (directUrl) {
                    var directProbe = await this.probeDirectStreamUrl(directUrl, {
                        path: srcPath,
                        route: 'copyVfsToLocal'
                    });
                    if (!directProbe.ok) {
                        url = '';
                    }
                }
                if (!url) {
                    var blobResult = await this.readVfsBlob(srcPath, this.inferMimeFromPath(displayName));
                    var blob = blobResult && blobResult.blob instanceof Blob
                        ? blobResult.blob
                        : new Blob([], { type: this.inferMimeFromPath(displayName) });
                    url = URL.createObjectURL(blob);
                }
                var a = document.createElement('a');
                a.href = url;
                a.download = displayName;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                if (!directUrl) {
                    URL.revokeObjectURL(url);
                }
            }
        },

        copyLocalToVfs: async function(files, dstDir, dstState) {
            var overwriteAll = false;
            for (var i = 0; i < files.length; i++) {
                if (this.state.operationCancelled) break;
                var file = files[i];
                this.updateProgress(i + 1, files.length, file.name);
                var dstPath = dstDir ? dstDir + '/' + file.name : file.name;
                if (!overwriteAll && dstState && dstState.entries) {
                    var existingEntry = this.findPaneEntryByName(dstState.entries, file.name);
                    if (existingEntry) {
                        if (existingEntry.isDir) {
                            throw new Error('Destination contains a directory named "' + file.name + '"');
                        }
                        var answer = await this.askOverwrite(file.name);
                        if (answer === 'skip') continue;
                        if (answer === 'cancel') break;
                        if (answer === 'all') overwriteAll = true;
                    }
                }
                var prepared = await this.normalizeLocalFileForVfsWrite(file);
                await window.virtualFS.write(
                    dstPath,
                    prepared.content,
                    'file-manager',
                    prepared.mimeType,
                    { preferArrayBuffer: true }
                );
                if ((file.size || 0) > 64 * 1024 * 1024) {
                    await this.ensureMirroredPathFlushed(dstPath, {
                        route: 'copyLocalToVfs',
                        size: Number(file.size || 0) || 0
                    });
                }
            }
        },

        _readFileAsArrayBuffer: function(file) {
            return new Promise(function(resolve, reject) {
                var reader = new FileReader();
                reader.onload = function() { resolve(reader.result); };
                reader.onerror = reject;
                reader.readAsArrayBuffer(file);
            });
        },

        normalizeLocalFileForVfsWrite: async function(file) {
            var name = file && file.name ? String(file.name) : '';
            var mimeType = (file && file.type) || this.inferMimeFromPath(name) || 'application/octet-stream';
            if (typeof Blob !== 'undefined' && file instanceof Blob) {
                return {
                    content: await this._readFileAsArrayBuffer(file),
                    mimeType: mimeType
                };
            }
            return {
                content: file,
                mimeType: mimeType
            };
        },

        fileToBase64: function(file) {
            return new Promise(function(resolve, reject) {
                var reader = new FileReader();
                reader.onload = function() {
                    var result = reader.result;
                    // Remove data URL prefix
                    var base64 = result.split(',')[1] || result;
                    resolve(base64);
                };
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
        },

        // F6 Move/Rename
        doMoveRename: async function() {
            var self = this;
            var paneId = this.state.activePane;
            var paneState = this.getPaneState(paneId);
            if (paneState.mode === 'local') return;

            var selected = this.getSelectedEntries(paneId);
            if (selected.length === 0) return;

            var otherPaneId = paneId === 'left' ? 'right' : 'left';
            var otherState = this.getPaneState(otherPaneId);
            var isVfs = paneState.mode === 'vfs';

            if (selected.length === 1) {
                var entry = selected[0];
                var cleanName = entry.name.replace(/\/$/g, '');
                var srcPath = paneState.path ? paneState.path + '/' + cleanName : cleanName;

                var sameMode = otherState.mode === paneState.mode && otherState.path !== paneState.path;
                if (sameMode) {
                    this.showProgress('Moving...');
                    try {
                        var dstPath = otherState.path ? otherState.path + '/' + cleanName : cleanName;
                        if (isVfs) {
                            if (window.virtualFS && typeof window.virtualFS.move === 'function') {
                                await window.virtualFS.move(srcPath, dstPath, 'file-manager');
                            } else {
                                var result = await window.virtualFS.read(srcPath);
                                await window.virtualFS.write(dstPath, result.data, 'file-manager', result.metadata.mimeType);
                                await window.virtualFS.deleteFile(srcPath);
                            }
                        } else {
                            await window.serverFiles.moveFile(srcPath, dstPath);
                        }
                    } catch (err) {
                        if (window.showExperienceNotification) window.showExperienceNotification('Move error: ' + err.message, '#f44336', 'white', 3000);
                    }
                    this.hideProgress();
                    this._clearPaneCache(paneId);
                    this._clearPaneCache(otherPaneId);
                    this.refreshPane(paneId);
                    this.refreshPane(otherPaneId);
                } else {
                    // Rename inline
                    this.showInlineInput(paneId, 'New name:', cleanName, function(newName) {
                        if (newName && newName !== cleanName) {
                            var dstPath = paneState.path ? paneState.path + '/' + newName : newName;
                            var doRename;
                            if (isVfs) {
                                if (window.virtualFS && typeof window.virtualFS.move === 'function') {
                                    doRename = window.virtualFS.move(srcPath, dstPath, 'file-manager');
                                } else {
                                    doRename = window.virtualFS.read(srcPath).then(function(result) {
                                        return window.virtualFS.write(dstPath, result.data, 'file-manager', result.metadata.mimeType).then(function() {
                                            return window.virtualFS.deleteFile(srcPath);
                                        });
                                    });
                                }
                            } else {
                                doRename = window.serverFiles.moveFile(srcPath, dstPath);
                            }
                            doRename.then(function() {
                                self._clearPaneCache(paneId);
                                self.refreshPane(paneId);
                            }).catch(function(err) {
                                if (window.showExperienceNotification) window.showExperienceNotification('Rename error: ' + err.message, '#f44336', 'white', 3000);
                            });
                        }
                    });
                }
            } else {
                // Multiple files: move to other pane (same mode only)
                if (otherState.mode !== paneState.mode) return;
                this.state.operationCancelled = false;
                this.showProgress('Moving ' + selected.length + ' file(s)...');
                for (var i = 0; i < selected.length; i++) {
                    if (this.state.operationCancelled) break;
                    var entry2 = selected[i];
                    var cn = entry2.name.replace(/\/$/g, '');
                    this.updateProgress(i + 1, selected.length, cn);
                    var sp = paneState.path ? paneState.path + '/' + cn : cn;
                    var dp = otherState.path ? otherState.path + '/' + cn : cn;
                    try {
                        if (isVfs) {
                            if (window.virtualFS && typeof window.virtualFS.move === 'function') {
                                await window.virtualFS.move(sp, dp, 'file-manager');
                            } else {
                                var r = await window.virtualFS.read(sp);
                                await window.virtualFS.write(dp, r.data, 'file-manager', r.metadata.mimeType);
                                await window.virtualFS.deleteFile(sp);
                            }
                        } else {
                            await window.serverFiles.moveFile(sp, dp);
                        }
                    } catch (err) { /* continue */ }
                }
                this.hideProgress();
                this._clearPaneCache(paneId);
                this._clearPaneCache(otherPaneId);
                this.refreshPane(paneId);
                this.refreshPane(otherPaneId);
            }
        },

        _clearPaneCache: function(paneId) {
            // no-op: directory caching removed, always fetches fresh
        },

        /**
         * Resolve which vault from context: entry, current path, or user selection.
         */
        _resolveVault: async function(entry, paneState) {
            var vault = (entry && entry._vault) ? entry._vault : null;
            if (!vault && paneState.path.indexOf('Vaults/') === 0) {
                try { vault = await window.vaultManager.getVaultForPath(paneState.path); } catch (e) {}
            }
            if (!vault) {
                try {
                    var allVaults = await window.vaultManager.listVaults();
                    var unlocked = allVaults.filter(function(v) { return !v.locked; });
                    if (unlocked.length === 1) {
                        vault = unlocked[0];
                    } else if (unlocked.length > 1) {
                        var names = unlocked.map(function(v) { return v.name; });
                        await window.showCustomAlert('Select vault:\n\n' + names.map(function(n, i) { return (i + 1) + '. ' + n; }).join('\n'), { title: 'Select Vault', type: 'info' });
                        vault = unlocked[0];
                    }
                } catch (e) {}
            }
            return vault;
        },

        // F7 MkDir
        doMkdir: function() {
            var self = this;
            var paneId = this.state.activePane;
            var paneState = this.getPaneState(paneId);
            if (paneState.mode === 'local') return;

            this.showInlineInput(paneId, 'New folder name:', '', function(name) {
                if (!name) return;
                var dirPath = paneState.path ? paneState.path + '/' + name : name;
                var mkdirOp;
                if (paneState.mode === 'vfs') {
                    mkdirOp = window.virtualFS.mkdir(dirPath, 'file-manager');
                } else {
                    mkdirOp = window.serverFiles.mkdir(dirPath);
                }
                mkdirOp.then(function() {
                    self._clearPaneCache(paneId);
                    self.refreshPane(paneId);
                }).catch(function(err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('MkDir error: ' + err.message, '#f44336', 'white', 3000);
                });
            });
        },

        // F8 Delete
        doDelete: async function() {
            var self = this;
            var paneId = this.state.activePane;
            var paneState = this.getPaneState(paneId);

            if (paneState.mode === 'local') {
                // Remove from local staging
                var sel = this.getSelectedEntries(paneId);
                if (sel.length === 0) return;
                sel.forEach(function(f) {
                    var idx = paneState.localFiles.indexOf(f);
                    if (idx !== -1) paneState.localFiles.splice(idx, 1);
                });
                paneState.selectedSet.clear();
                paneState.cursorIndex = Math.min(paneState.cursorIndex, paneState.localFiles.length - 1);
                this.renderLocalEntries(paneId);
                return;
            }

            var selected = this.getSelectedEntries(paneId);
            if (selected.length === 0) return;

            var names = selected.map(function(e) { return e.name.replace(/\/$/g, ''); });
            var isVfs = paneState.mode === 'vfs';
            var inVfsTrash = isVfs && paneState.path === '.trash';
            var inTrashPane = !isVfs && this.isTrashPath(paneState.path);
            var msg;
            if (inVfsTrash) {
                msg = selected.length === 1 ? 'Delete "' + names[0] + '" permanently?' : 'Delete ' + selected.length + ' item(s) permanently?';
            } else if (isVfs) {
                msg = selected.length === 1 ? 'Move "' + names[0] + '" to Trash?' : 'Move ' + selected.length + ' item(s) to Trash?';
            } else if (inTrashPane) {
                msg = selected.length === 1 ? 'Delete "' + names[0] + '" permanently?' : 'Delete ' + selected.length + ' item(s) permanently?';
            } else {
                msg = selected.length === 1 ? 'Move "' + names[0] + '" to Trash?' : 'Move ' + selected.length + ' item(s) to Trash?';
            }

            this.showInlineConfirm(paneId, msg, async function() {
                self.showProgress(inVfsTrash || inTrashPane ? 'Deleting permanently...' : 'Moving to Trash...');
                for (var i = 0; i < selected.length; i++) {
                    var entry = selected[i];
                    var cleanName = entry.name.replace(/\/$/g, '');
                    var filePath = isVfs
                        ? self.resolveVfsFilePath(entry, paneId)
                        : (paneState.path ? paneState.path + '/' + cleanName : cleanName);
                    self.updateProgress(i + 1, selected.length, cleanName);
                    try {
                        if (inVfsTrash) {
                            // Permanent delete from VFS trash — use actual IDB key path
                            var trashIdbPath = entry._trashIdbPath || filePath;
                            await window.virtualFS.deletePermanently(trashIdbPath);
                        } else if (isVfs) {
                            // Soft delete → move to VFS trash
                            if (window.userManager &&
                                typeof window.userManager.resolveHomeRemoteStoragePath === 'function' &&
                                typeof window.userManager.deleteHomeMirrorEntry === 'function' &&
                                window.userManager.resolveHomeRemoteStoragePath(filePath)) {
                                await window.userManager.deleteHomeMirrorEntry(filePath);
                            } else {
                                await window.virtualFS.deleteFile(filePath);
                            }
                        } else if (inTrashPane) {
                            await self.deleteTrashFilePermanently(filePath, !!entry.isDir);
                        } else {
                            await self.moveFileToTrash(filePath, !!entry.isDir);
                        }
                    } catch (err) {
                        if (window.showExperienceNotification) window.showExperienceNotification('Delete error (' + cleanName + '): ' + err.message, '#f44336', 'white', 3000);
                    }
                }
                self.hideProgress();
                paneState.selectedSet.clear();
                self._clearPaneCache('left');
                self._clearPaneCache('right');
                self.refreshPane('left');
                self.refreshPane('right');
                self.updateQuota();
                if (isVfs || inVfsTrash) self.dispatchTrashStateChanged();
            });
        },

        doDeletePermanently: async function() {
            var self = this;
            var paneId = this.state.activePane;
            var paneState = this.getPaneState(paneId);
            if (!paneState || paneState.mode === 'local') return;

            var selected = this.getSelectedEntries(paneId);
            if (selected.length === 0) return;

            var names = selected.map(function(e) { return e.name.replace(/\/$/g, ''); });
            var msg = selected.length === 1
                ? 'Delete "' + names[0] + '" permanently?'
                : 'Delete ' + selected.length + ' item(s) permanently?';

            this.showInlineConfirm(paneId, msg, async function() {
                self.showProgress('Deleting permanently...');
                for (var i = 0; i < selected.length; i++) {
                    var entry = selected[i];
                    var cleanName = entry.name.replace(/\/$/g, '');
                    var fullPath = paneState.mode === 'vfs'
                        ? self.resolveVfsFilePath(entry, paneId)
                        : self.resolveServerFilePath(entry, paneId);
                    self.updateProgress(i + 1, selected.length, cleanName);
                    try {
                        await self.deletePathPermanently(paneState.mode, fullPath, !!entry.isDir);
                    } catch (err) {
                        if (window.showExperienceNotification) {
                            window.showExperienceNotification('Delete error (' + cleanName + '): ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                }
                self.hideProgress();
                paneState.selectedSet.clear();
                self._clearPaneCache('left');
                self._clearPaneCache('right');
                self.refreshPane('left');
                self.refreshPane('right');
                self.updateQuota();
                if (paneState.mode === 'vfs') self.dispatchTrashStateChanged();
            });
        },

        // ========================
        // LOCAL PANE
        // ========================
        addLocalFiles: function(paneId, files) {
            var paneState = this.getPaneState(paneId);
            if (paneState.mode === 'server') {
                this.uploadDroppedFiles(paneId, files);
                return;
            }
            if (paneState.mode === 'vfs') {
                this.uploadDroppedFilesToVfs(paneId, files);
                return;
            }
            paneState.selectedSet.clear();
            files.forEach(function(f) { paneState.localFiles.push(f); });
            files.forEach(function(f) {
                if (f && f.name) paneState.selectedSet.add(String(f.name));
            });
            if (paneState.localFiles.length > 0) {
                paneState.cursorIndex = Math.max(0, paneState.localFiles.length - files.length);
            }
            this.renderLocalEntries(paneId);
        },

        triggerLocalFilePick: function(paneId) {
            var self = this;
            if (this.fileInput) {
                // Tag which pane requested
                this.fileInput._targetPane = paneId;
                this.fileInput.multiple = true;
                this.fileInput.click();
            }
        },

        findPaneEntryByName: function(entries, name) {
            var cleanName = String(name || '').replace(/\/$/g, '');
            for (var i = 0; i < (entries || []).length; i++) {
                var entry = entries[i];
                var entryName = String(entry && entry.name || '').replace(/\/$/g, '');
                if (entryName === cleanName) return entry;
            }
            return null;
        },

        uploadDroppedFiles: async function(paneId, files) {
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'server') return;

            this.state.operationCancelled = false;
            this.showProgress('Uploading ' + files.length + ' file(s)...');

            for (var i = 0; i < files.length; i++) {
                if (this.state.operationCancelled) break;
                var file = files[i];
                var self = this;
                var totalBytes = Math.max(0, Number(file && file.size) || 0);
                this.updateUploadProgress(i, files.length, file.name, 0, totalBytes, 'starting');
                try {
                    await this.uploadServerFile(file.name, file, paneState.path, {
                        filePriority: 'critical',
                        fileOrigin: 'file-manager:drop-upload',
                        fileDeadlineMs: 120000,
                        httpTimeoutMs: 45000,
                        maxRetries: 5,
                        onProgress: function(progress) {
                            self.updateUploadProgress(
                                i,
                                files.length,
                                file.name,
                                progress && typeof progress.loaded !== 'undefined' ? progress.loaded : totalBytes,
                                progress && typeof progress.total !== 'undefined' ? progress.total : totalBytes,
                                progress && progress.state,
                                progress
                            );
                        }
                    });
                    this.updateUploadProgress(i, files.length, file.name, totalBytes, totalBytes, 'done');
                } catch (err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Upload error: ' + err.message, '#f44336', 'white', 3000);
                }
            }

            this.hideProgress();
            this.refreshPane(paneId);
            this.updateQuota();
        },

        uploadDroppedFilesToVfs: async function(paneId, files) {
            var paneState = this.getPaneState(paneId);
            var overwriteAll = false;
            this.state.operationCancelled = false;
            this.showProgress('Writing ' + files.length + ' file(s) to Main...');
            for (var i = 0; i < files.length; i++) {
                if (this.state.operationCancelled) break;
                var file = files[i];
                this.updateProgress(i + 1, files.length, file.name);
                try {
                    var dstPath = paneState.path ? paneState.path + '/' + file.name : file.name;
                    if (!overwriteAll && paneState.entries) {
                        var existingEntry = this.findPaneEntryByName(paneState.entries, file.name);
                        if (existingEntry) {
                            if (existingEntry.isDir) {
                                throw new Error('Destination contains a directory named "' + file.name + '"');
                            }
                            var answer = await this.askOverwrite(file.name);
                            if (answer === 'skip') continue;
                            if (answer === 'cancel') break;
                            if (answer === 'all') overwriteAll = true;
                        }
                    }
                    var prepared = await this.normalizeLocalFileForVfsWrite(file);
                    await window.virtualFS.write(
                        dstPath,
                        prepared.content,
                        'file-manager',
                        prepared.mimeType,
                        { preferArrayBuffer: true }
                    );
                } catch (err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Write error: ' + err.message, '#f44336', 'white', 3000);
                }
            }
            this.hideProgress();
            this._clearPaneCache(paneId);
            this.refreshPane(paneId);
        },

        // ========================
        // INLINE INPUT / CONFIRM
        // ========================
        showInlineInput: function(paneId, placeholder, defaultValue, callback) {
            var paneEl = this.getPaneEl(paneId);
            // Remove existing
            var existing = paneEl.querySelector('.fm-inline-input');
            if (existing) existing.remove();

            var wrapper = document.createElement('div');
            wrapper.className = 'fm-inline-input';

            var input = document.createElement('input');
            input.type = 'text';
            input.placeholder = placeholder;
            input.value = defaultValue || '';

            var okBtn = document.createElement('button');
            okBtn.textContent = 'OK';
            var cancelBtn = document.createElement('button');
            cancelBtn.textContent = 'X';

            wrapper.appendChild(input);
            wrapper.appendChild(okBtn);
            wrapper.appendChild(cancelBtn);

            // Insert before status bar
            var statusEl = paneEl.querySelector('.fm-pane-status');
            if (statusEl) paneEl.insertBefore(wrapper, statusEl);
            else paneEl.appendChild(wrapper);

            var doConfirm = function() { var v = input.value.trim(); wrapper.remove(); if (callback) callback(v); };
            var doCancel = function() { wrapper.remove(); };

            okBtn.addEventListener('click', doConfirm);
            cancelBtn.addEventListener('click', doCancel);
            input.addEventListener('keydown', function(e) {
                e.stopPropagation();
                if (e.key === 'Enter') doConfirm();
                else if (e.key === 'Escape') doCancel();
            });
            setTimeout(function() { input.focus(); input.select(); }, 50);
        },

        showInlineConfirm: function(paneId, message, callback) {
            var paneEl = this.getPaneEl(paneId);
            var existing = paneEl.querySelector('.fm-inline-confirm');
            if (existing) existing.remove();

            var wrapper = document.createElement('div');
            wrapper.className = 'fm-inline-confirm';

            var msg = document.createElement('span');
            msg.textContent = message;
            var yesBtn = document.createElement('button');
            yesBtn.textContent = 'Yes';
            var noBtn = document.createElement('button');
            noBtn.textContent = 'No';

            wrapper.appendChild(msg);
            wrapper.appendChild(yesBtn);
            wrapper.appendChild(noBtn);

            var statusEl = paneEl.querySelector('.fm-pane-status');
            if (statusEl) paneEl.insertBefore(wrapper, statusEl);
            else paneEl.appendChild(wrapper);

            yesBtn.addEventListener('click', function() { wrapper.remove(); if (callback) callback(); });
            noBtn.addEventListener('click', function() { wrapper.remove(); });
            setTimeout(function() { yesBtn.focus(); }, 50);
        },

        showVfsSearch: function(paneId) {
            var self = this;
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'vfs') return;

            var paneEl = this.getPaneEl(paneId);
            var existing = paneEl.querySelector('.fm-vfs-search-bar');
            if (existing) { existing.querySelector('input').focus(); return; }

            var bar = document.createElement('div');
            bar.className = 'fm-vfs-search-bar fm-inline-confirm';
            bar.innerHTML = '<span>\uD83D\uDD0D Search VFS:</span> <input type="text" placeholder="Search files..." style="flex:1;background:#222;color:#eee;border:1px solid #555;padding:2px 6px;font-size:12px;border-radius:3px;"> <button>Go</button> <button>Close</button>';

            var statusEl = paneEl.querySelector('.fm-pane-status');
            if (statusEl) paneEl.insertBefore(bar, statusEl);
            else paneEl.appendChild(bar);

            var input = bar.querySelector('input');
            var goBtn = bar.querySelectorAll('button')[0];
            var closeBtn = bar.querySelectorAll('button')[1];

            function doSearch() {
                var query = input.value.trim();
                if (!query) return;
                if (!window.vfsSearch) return;

                // Build index if not done yet
                var searchPromise;
                if (!window.vfsSearch.isIndexed()) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Building search index...', '#2196F3', 'white', 1500);
                    searchPromise = window.vfsSearch.buildIndex().then(function () {
                        return window.vfsSearch.search(query);
                    });
                } else {
                    searchPromise = Promise.resolve(window.vfsSearch.search(query));
                }

                searchPromise.then(function (results) {
                    if (results.length === 0) {
                        if (window.showExperienceNotification) window.showExperienceNotification('No results for "' + query + '"', '#FF9800', 'white', 2000);
                        return;
                    }
                    // Display results as a flat list in the active pane
                    var entries = results.map(function (path) {
                        var info = window.vfsSearch.getEntryInfo ? window.vfsSearch.getEntryInfo(path) : null;
                        var name = path.split('/').pop() || path;
                        return {
                            name: name,
                            path: path,
                            size: 0,
                            mtime: '',
                            isDir: info ? info.isDir : false,
                            _searchResult: true,
                            _fullPath: path
                        };
                    });
                    paneState.entries = entries;
                    paneState.path = '(search: ' + query + ')';
                    paneState.cursorIndex = 0;
                    paneState.selectedSet.clear();
                    self.updatePathDisplay(paneId);
                    self.renderServerEntries(paneId);
                    if (window.showExperienceNotification) window.showExperienceNotification(results.length + ' result(s) found', '#4CAF50', 'white', 1500);
                }).catch(function (err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Search error: ' + err.message, '#f44336', 'white', 3000);
                });
            }

            input.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') doSearch();
                if (e.key === 'Escape') { bar.remove(); }
                e.stopPropagation(); // Prevent FM keyboard handler
            });
            goBtn.addEventListener('click', doSearch);
            closeBtn.addEventListener('click', function () { bar.remove(); });
            setTimeout(function () { input.focus(); }, 50);
        },

        // Overwrite confirm (returns promise: 'yes', 'no', 'all', 'skip', 'cancel')
        askOverwrite: function(filename) {
            var self = this;
            return new Promise(function(resolve) {
                var overlay = document.createElement('div');
                overlay.className = 'fm-overwrite-overlay';
                var box = document.createElement('div');
                box.className = 'fm-overwrite-box';
                var msg = document.createElement('div');
                msg.className = 'fm-overwrite-msg';
                msg.textContent = 'File "' + filename + '" already exists. Overwrite?';
                var btns = document.createElement('div');
                btns.className = 'fm-overwrite-btns';

                ['Yes', 'All', 'Skip', 'Cancel'].forEach(function(label) {
                    var btn = document.createElement('button');
                    btn.textContent = label;
                    btn.addEventListener('click', function() {
                        overlay.remove();
                        resolve(label.toLowerCase());
                    });
                    btns.appendChild(btn);
                });

                box.appendChild(msg);
                box.appendChild(btns);
                overlay.appendChild(box);
                self.panel.appendChild(overlay);
            });
        },

        // ========================
        // PROPERTIES DIALOG
        // ========================
        showPropertiesDialog: function(entry, paneId) {
            var self = this;
            var paneState = this.getPaneState(paneId);
            var isVfs = paneState.mode === 'vfs';
            var cleanName = entry.name.replace(/\/$/g, '');
            var fullPath = isVfs ? this.resolveVfsFilePath(entry, paneId) : this.resolveServerFilePath(entry, paneId);

            // Parse mode string to octal number
            var modeStr = entry.mode || '644';
            // Remove leading '0o' or '0' prefix if present
            var modeOctal = parseInt(modeStr.replace(/^0o?/, ''), 8) || 0o644;

            // Build overlay
            var overlay = document.createElement('div');
            overlay.className = 'fm-props-overlay';
            var box = document.createElement('div');
            box.className = 'fm-props-box';

            // Title
            var title = document.createElement('div');
            title.className = 'fm-props-title';
            title.textContent = 'Properties: ' + cleanName;
            box.appendChild(title);

            // File info rows
            var infoRows = [
                { label: 'Name:', value: cleanName },
                { label: 'Size:', value: entry.isDir ? '<DIR>' : self.formatSize(entry.size) },
                { label: 'Modified:', value: entry.mtime ? self.formatDate(entry.mtime) : '' }
            ];
            // Vault/encryption info for VFS files
            if (isVfs && entry.encryption) {
                infoRows.push({ label: 'Encryption:', value: entry.encryption === 'e2ee' ? 'AES-256-GCM (E2EE)' : 'None' });
            }
            if (isVfs && entry.compression) {
                infoRows.push({ label: 'Compression:', value: entry.compression === 'brotli' ? 'Brotli' : 'None' });
            }
            if (isVfs && entry.originalSize && !entry.isDir) {
                infoRows.push({ label: 'Original Size:', value: self.formatSize(entry.originalSize) });
                if (entry.size && entry.originalSize > entry.size) {
                    var ratio = ((1 - entry.size / entry.originalSize) * 100).toFixed(1);
                    infoRows.push({ label: 'Savings:', value: ratio + '%' });
                }
            }
            if (isVfs && entry._vault) {
                infoRows.push({ label: 'Vault:', value: entry._vault.name + (entry._vaultLocked ? ' (locked)' : ' (unlocked)') });
            }
            infoRows.forEach(function(r) {
                var row = document.createElement('div');
                row.className = 'fm-props-row';
                var lbl = document.createElement('span');
                lbl.className = 'fm-props-label';
                lbl.textContent = r.label;
                var val = document.createElement('span');
                val.className = 'fm-props-value';
                val.textContent = r.value;
                row.appendChild(lbl);
                row.appendChild(val);
                box.appendChild(row);
            });

            if (isVfs && !entry._vault && ((window.mirrorMountManager && typeof window.mirrorMountManager.getPathStatus === 'function') || (entry.isDir && window.dirMirror && typeof window.dirMirror.getMirrorDiagnostics === 'function'))) {
                var mirrorSection = document.createElement('div');
                mirrorSection.className = 'fm-props-section';
                mirrorSection.textContent = 'Mirror Status';
                box.appendChild(mirrorSection);

                var mirrorBody = document.createElement('div');
                mirrorBody.className = 'fm-props-note';
                mirrorBody.textContent = 'Loading mirror status...';
                box.appendChild(mirrorBody);

                var mirrorButtons = document.createElement('div');
                mirrorButtons.className = 'fm-props-action-row';
                mirrorButtons.style.display = 'none';
                box.appendChild(mirrorButtons);

                function formatMirrorTimestamp(ts) {
                    var n = Number(ts) || 0;
                    if (!n) return 'Never';
                    try {
                        return new Date(n).toLocaleString();
                    } catch (e) {
                        return 'Never';
                    }
                }

                function appendMirrorRow(labelText, valueText) {
                    var row = document.createElement('div');
                    row.className = 'fm-props-row';
                    var lbl = document.createElement('span');
                    lbl.className = 'fm-props-label';
                    lbl.textContent = labelText;
                    var val = document.createElement('span');
                    val.className = 'fm-props-value';
                    val.textContent = valueText;
                    row.appendChild(lbl);
                    row.appendChild(val);
                    mirrorBody.appendChild(row);
                }

                function notifyMirrorError(message) {
                    if (window.showExperienceNotification) {
                        window.showExperienceNotification(message, '#f44336', 'white', 3000);
                    }
                }

                async function promptMirrorMegabytes(message, defaultBytes, placeholder) {
                    var defaultMb = Math.max(0.1, Math.round(((Number(defaultBytes) || 0) / (1024 * 1024)) * 10) / 10);
                    var input = null;
                    if (typeof window.showCustomPrompt === 'function') {
                        input = await window.showCustomPrompt(message, {
                            defaultValue: String(defaultMb),
                            placeholder: placeholder || 'MB'
                        });
                    } else {
                        input = window.prompt(message, String(defaultMb));
                    }
                    if (input === null || typeof input === 'undefined') return null;
                    var numeric = Number(String(input).replace(',', '.').trim());
                    if (!isFinite(numeric) || numeric <= 0) {
                        throw new Error('Enter a positive number of MB');
                    }
                    return Math.round(numeric * 1024 * 1024);
                }

                async function refreshMirrorInfo() {
                    mirrorBody.innerHTML = '';
                    mirrorBody.className = 'fm-props-note';
                    mirrorButtons.innerHTML = '';
                    mirrorButtons.style.display = 'none';
                    try {
                        var manager = window.mirrorMountManager || null;
                        var pathStatus = manager && typeof manager.getPathStatus === 'function'
                            ? await manager.getPathStatus(fullPath)
                            : null;
                        var diag = null;
                        if (pathStatus && pathStatus.rootPath && manager && typeof manager.getRootStatus === 'function') {
                            diag = await manager.getRootStatus(pathStatus.rootPath);
                        } else if (entry.isDir && window.dirMirror && typeof window.dirMirror.getMirrorDiagnostics === 'function') {
                            diag = await window.dirMirror.getMirrorDiagnostics(fullPath);
                        }
                        if (!overlay.isConnected) return;
                        if (!diag || !diag.enabled) {
                            mirrorBody.textContent = 'Not mirrored.';
                            return;
                        }

                        appendMirrorRow('Root:', diag.displayPath || diag.path || fullPath);
                        if (pathStatus) {
                            appendMirrorRow('Entry:', pathStatus.displayPath || fullPath);
                            appendMirrorRow('Cache State:', pathStatus.cacheState || 'manifest-only');
                            appendMirrorRow('Cached:', pathStatus.cached ? 'Yes' : 'No');
                            appendMirrorRow('Dirty:', pathStatus.dirty ? 'Yes' : 'No');
                            appendMirrorRow('Pinned:', pathStatus.pinned ? 'Yes' : 'No');
                            appendMirrorRow('Remote Only:', pathStatus.remoteOnly ? 'Yes' : 'No');
                            if (pathStatus.failed) {
                                appendMirrorRow('Sync Failed:', 'Yes');
                            }
                            if (!pathStatus.isRoot) {
                                appendMirrorRow('Sync To Server:', pathStatus.excluded ? 'No (local only)' : 'Yes');
                            }
                        }
                        appendMirrorRow('Mode:', diag.mode || 'push');
                        appendMirrorRow('Priority:', (diag.priorityLabel || 'Normal') + ' (' + String(diag.priority || 0) + ')');
                        appendMirrorRow('Auto Flush:', diag.autoFlush ? 'Yes' : 'No');
                        appendMirrorRow('Remote-first:', diag.remoteFirst ? ('Yes' + (diag.remoteFirstReason ? ' (' + diag.remoteFirstReason + ')' : '')) : 'No');
                        if (window.storageHealth && typeof window.storageHealth.getStatus === 'function') {
                            try {
                                var storageStatus = window.storageHealth.getStatus();
                                appendMirrorRow('Storage:', String(storageStatus.mode || 'normal') + ' / ' + String(storageStatus.state || 'unknown'));
                            } catch (eStorageStatus) {
                                // ignore
                            }
                        }
                        appendMirrorRow('Scheduler:', diag.activeFlush ? 'Active' : (diag.scheduledFlush ? 'Queued' : 'Idle'));
                        if (diag.nextFlushAt) {
                            appendMirrorRow('Next Flush:', formatMirrorTimestamp(diag.nextFlushAt));
                        }
                        appendMirrorRow('Last Sync:', formatMirrorTimestamp(diag.lastSync));
                        appendMirrorRow('Last Flush:', formatMirrorTimestamp(diag.lastFlushAt));
                        appendMirrorRow('Manifest:', String(diag.manifestRevision || 0));
                        appendMirrorRow(
                            'Queue:',
                            'Pending ' + ((diag.queueStats && diag.queueStats.pending) || 0) +
                            ' • Syncing ' + ((diag.queueStats && diag.queueStats.syncing) || 0) +
                            ' • Failed ' + ((diag.queueStats && diag.queueStats.failed) || 0)
                        );
                        appendMirrorRow(
                            'Cache:',
                            'Manifest ' + ((diag.cacheStats && diag.cacheStats.manifestOnly) || 0) +
                            ' • Cached ' + ((diag.cacheStats && diag.cacheStats.cached) || 0) +
                            ' • Pinned ' + ((diag.cacheStats && diag.cacheStats.pinned) || 0) +
                            ' • Dirty ' + ((diag.cacheStats && diag.cacheStats.dirty) || 0) +
                            ' • Remote-only ' + ((diag.cacheStats && diag.cacheStats.remoteOnly) || 0)
                        );
                        appendMirrorRow(
                            'Cache Policy:',
                            'Budget ' + self.formatSize(diag.cacheBudgetBytes || 0) +
                            ' • Used ' + self.formatSize(diag.cacheUsageBytes || 0) +
                            ' • Auto-cache cap ' + self.formatSize(diag.maxAutoCacheFileBytes || 0)
                        );
                        appendMirrorRow('Conflicts:', String(diag.conflictCount || 0));

                        if (diag.lastError) {
                            var errorNote = document.createElement('div');
                            errorNote.className = 'fm-props-error';
                            errorNote.textContent = diag.lastError;
                            mirrorBody.appendChild(errorNote);
                        }
                        if (diag.conflictCount > 0) {
                            var conflictNote = document.createElement('div');
                            conflictNote.className = 'fm-props-note';
                            conflictNote.textContent = 'Review .conflict-* files before deleting them.';
                            mirrorBody.appendChild(conflictNote);
                        }

                        function buildActionButton(label, handler) {
                            var btn = document.createElement('button');
                            btn.textContent = label;
                            btn.addEventListener('click', handler);
                            mirrorButtons.appendChild(btn);
                        }

                        buildActionButton('Refresh', function() {
                            refreshMirrorInfo();
                        });
                        buildActionButton('Flush Now', async function() {
                            try {
                                if (manager && typeof manager.flushDirty === 'function') {
                                    await manager.flushDirty(diag.path, { reason: 'file-properties' });
                                } else if (window.dirMirror && typeof window.dirMirror.pushMirror === 'function') {
                                    await window.dirMirror.pushMirror(fullPath, { force: true, deleteStale: true });
                                }
                                refreshMirrorInfo();
                            } catch (err) {
                                notifyMirrorError('Mirror flush failed: ' + err.message);
                            }
                        });
                        buildActionButton('Refresh Manifest', async function() {
                            try {
                                if (manager && typeof manager.refreshManifest === 'function') {
                                    await manager.refreshManifest(diag.path, { hydratePinned: true, reason: 'file-properties' });
                                } else if (window.dirMirror && typeof window.dirMirror.pullMirror === 'function') {
                                    await window.dirMirror.pullMirror(fullPath);
                                }
                                refreshMirrorInfo();
                            } catch (err) {
                                notifyMirrorError('Mirror refresh failed: ' + err.message);
                            }
                        });
                        if (manager && pathStatus && !pathStatus.isRoot && !pathStatus.isDir && typeof manager.downloadPath === 'function') {
                            buildActionButton('Download Now', async function() {
                                try {
                                    await manager.downloadPath(fullPath);
                                    refreshMirrorInfo();
                                } catch (err) {
                                    notifyMirrorError('Mirror download failed: ' + err.message);
                                }
                            });
                        }
                        if (manager && pathStatus && !pathStatus.isRoot && !pathStatus.isDir && typeof manager.setPinnedPath === 'function') {
                            buildActionButton(pathStatus.pinned ? 'Unpin' : 'Pin', async function() {
                                try {
                                    await manager.setPinnedPath(fullPath, !pathStatus.pinned);
                                    refreshMirrorInfo();
                                } catch (err) {
                                    notifyMirrorError('Mirror pin update failed: ' + err.message);
                                }
                            });
                        }
                        if (manager && pathStatus && !pathStatus.isRoot && !pathStatus.isDir && typeof manager.setRemoteOnlyPath === 'function') {
                            buildActionButton(pathStatus.remoteOnly ? 'Allow Caching' : 'Keep Remote Only', async function() {
                                try {
                                    await manager.setRemoteOnlyPath(fullPath, !pathStatus.remoteOnly);
                                    refreshMirrorInfo();
                                } catch (err) {
                                    notifyMirrorError('Mirror cache mode update failed: ' + err.message);
                                }
                            });
                        }
                        if (manager && pathStatus && !pathStatus.isRoot && typeof manager.setExcluded === 'function') {
                            buildActionButton(pathStatus.excluded ? 'Sync To Server' : 'Make Local Only', async function() {
                                try {
                                    await manager.setExcluded(pathStatus.rootPath, pathStatus.relPath, !pathStatus.excluded);
                                    refreshMirrorInfo();
                                } catch (err) {
                                    notifyMirrorError('Mirror toggle failed: ' + err.message);
                                }
                            });
                        }
                        if (manager && typeof manager.setRootOptions === 'function') {
                            buildActionButton(diag.autoFlush ? 'Pause Root Flush' : 'Resume Root Flush', async function() {
                                try {
                                    await manager.setRootOptions(diag.path, { autoFlush: !diag.autoFlush });
                                    refreshMirrorInfo();
                                } catch (err) {
                                    notifyMirrorError('Mirror root update failed: ' + err.message);
                                }
                            });
                        }
                        if (manager && typeof manager.trimCache === 'function') {
                            buildActionButton('Trim Root Cache', async function() {
                                try {
                                    await manager.trimCache(diag.path, { aggressive: true, reason: 'file-properties' });
                                    refreshMirrorInfo();
                                } catch (err) {
                                    notifyMirrorError('Mirror trim failed: ' + err.message);
                                }
                            });
                        }
                        if (manager && typeof manager.cycleRootPriority === 'function') {
                            buildActionButton('Cycle Root Priority (' + (diag.priorityLabel || 'Normal') + ')', async function() {
                                try {
                                    await manager.cycleRootPriority(diag.path);
                                    refreshMirrorInfo();
                                } catch (err) {
                                    notifyMirrorError('Mirror priority update failed: ' + err.message);
                                }
                            });
                        }
                        if (manager && typeof manager.setRootOptions === 'function') {
                            buildActionButton('Set Cache Budget (' + self.formatSize(diag.cacheBudgetBytes || 0) + ')', async function() {
                                try {
                                    var nextBudgetBytes = await promptMirrorMegabytes(
                                        'Set mirror cache budget for ' + (diag.displayPath || diag.path || fullPath) + ' (MB):',
                                        diag.cacheBudgetBytes || 0,
                                        'Cache budget in MB'
                                    );
                                    if (nextBudgetBytes === null) return;
                                    await manager.setRootOptions(diag.path, { cacheBudgetBytes: nextBudgetBytes });
                                    refreshMirrorInfo();
                                } catch (err) {
                                    notifyMirrorError('Mirror cache budget update failed: ' + err.message);
                                }
                            });
                            buildActionButton('Set Auto-cache Cap (' + self.formatSize(diag.maxAutoCacheFileBytes || 0) + ')', async function() {
                                try {
                                    var nextCapBytes = await promptMirrorMegabytes(
                                        'Set per-file auto-cache cap for ' + (diag.displayPath || diag.path || fullPath) + ' (MB):',
                                        diag.maxAutoCacheFileBytes || 0,
                                        'Auto-cache cap in MB'
                                    );
                                    if (nextCapBytes === null) return;
                                    await manager.setRootOptions(diag.path, { maxAutoCacheFileBytes: nextCapBytes });
                                    refreshMirrorInfo();
                                } catch (err) {
                                    notifyMirrorError('Mirror auto-cache cap update failed: ' + err.message);
                                }
                            });
                        }
                        mirrorButtons.style.display = 'flex';
                    } catch (err) {
                        mirrorBody.className = 'fm-props-error';
                        mirrorBody.textContent = 'Failed to load mirror status: ' + (err && err.message ? err.message : String(err));
                    }
                }

                refreshMirrorInfo();
            }

            // Owner/Group inputs
            var ownerSection = document.createElement('div');
            ownerSection.className = 'fm-props-section';
            ownerSection.textContent = 'Ownership';
            box.appendChild(ownerSection);

            var ownerRow = document.createElement('div');
            ownerRow.className = 'fm-props-row';
            var ownerLbl = document.createElement('span');
            ownerLbl.className = 'fm-props-label';
            ownerLbl.textContent = 'Owner:';
            var ownerInput = document.createElement('input');
            ownerInput.type = 'text';
            ownerInput.value = entry.owner || '';
            ownerInput.disabled = false;
            ownerRow.appendChild(ownerLbl);
            ownerRow.appendChild(ownerInput);
            box.appendChild(ownerRow);

            var groupRow = document.createElement('div');
            groupRow.className = 'fm-props-row';
            var groupLbl = document.createElement('span');
            groupLbl.className = 'fm-props-label';
            groupLbl.textContent = 'Group:';
            var groupInput = document.createElement('input');
            groupInput.type = 'text';
            groupInput.value = entry.group || '';
            groupInput.disabled = false;
            groupRow.appendChild(groupLbl);
            groupRow.appendChild(groupInput);
            box.appendChild(groupRow);

            // Permission checkboxes
            var permSection = document.createElement('div');
            permSection.className = 'fm-props-section';
            permSection.textContent = 'Permissions';
            box.appendChild(permSection);

            var grid = document.createElement('div');
            grid.className = 'fm-perms-grid';

            // Header row
            var emptyHeader = document.createElement('div');
            grid.appendChild(emptyHeader);
            ['Read', 'Write', 'Execute'].forEach(function(h) {
                var hdr = document.createElement('div');
                hdr.className = 'fm-perms-header';
                hdr.textContent = h;
                grid.appendChild(hdr);
            });

            // Permission rows: Owner, Group, Other
            var permRows = [
                { label: 'Owner', shift: 6 },
                { label: 'Group', shift: 3 },
                { label: 'Other', shift: 0 }
            ];
            var checkboxes = [];

            permRows.forEach(function(pr) {
                var rowLabel = document.createElement('div');
                rowLabel.textContent = pr.label;
                rowLabel.style.fontWeight = 'bold';
                grid.appendChild(rowLabel);

                [4, 2, 1].forEach(function(bit) {
                    var label = document.createElement('label');
                    var cb = document.createElement('input');
                    cb.type = 'checkbox';
                    cb.checked = !!(modeOctal & (bit << pr.shift));
                    cb.dataset.shift = pr.shift;
                    cb.dataset.bit = bit;
                    checkboxes.push(cb);
                    label.appendChild(cb);
                    grid.appendChild(label);
                });
            });

            box.appendChild(grid);

            // Octal display
            var octalRow = document.createElement('div');
            octalRow.className = 'fm-props-row';
            var octalLbl = document.createElement('span');
            octalLbl.className = 'fm-props-label';
            octalLbl.textContent = 'Octal:';
            var octalVal = document.createElement('span');
            octalVal.className = 'fm-props-value';
            function updateOctalDisplay() {
                var m = 0;
                checkboxes.forEach(function(cb) {
                    if (cb.checked) m |= (parseInt(cb.dataset.bit) << parseInt(cb.dataset.shift));
                });
                octalVal.textContent = '0' + m.toString(8);
            }
            updateOctalDisplay();
            checkboxes.forEach(function(cb) {
                cb.addEventListener('change', updateOctalDisplay);
            });
            octalRow.appendChild(octalLbl);
            octalRow.appendChild(octalVal);
            box.appendChild(octalRow);

            // Buttons
            var btnsDiv = document.createElement('div');
            btnsDiv.className = 'fm-props-btns';

            var okBtn = document.createElement('button');
            okBtn.textContent = 'OK';
            okBtn.addEventListener('click', async function() {
                try {
                    // Build new mode from checkboxes
                    var newMode = 0;
                    checkboxes.forEach(function(cb) {
                        if (cb.checked) newMode |= (parseInt(cb.dataset.bit) << parseInt(cb.dataset.shift));
                    });
                    var newModeStr = newMode.toString(8);

                    if (isVfs) {
                        // VFS backend
                        if (newMode !== modeOctal) {
                            await window.virtualFS.chmod(fullPath, newModeStr);
                        }
                        var newOwner = ownerInput.value.trim();
                        var newGroup = groupInput.value.trim();
                        if (newOwner && newOwner !== entry.owner) {
                            var ownerSpec = newOwner;
                            if (newGroup && newGroup !== entry.group) ownerSpec += ':' + newGroup;
                            await window.virtualFS.chown(fullPath, ownerSpec);
                        } else if (newGroup && newGroup !== entry.group) {
                            await window.virtualFS.chgrp(fullPath, newGroup);
                        }
                    } else {
                        // Server backend
                        if (newMode !== modeOctal) {
                            await window.serverFiles.chmod(fullPath, newModeStr);
                        }
                        var newOwner = ownerInput.value.trim();
                        var newGroup = groupInput.value.trim();
                        if (newOwner && newOwner !== entry.owner) {
                            var ownerSpec = newOwner;
                            if (newGroup && newGroup !== entry.group) ownerSpec += ':' + newGroup;
                            await window.serverFiles.chown(fullPath, ownerSpec);
                        } else if (newGroup && newGroup !== entry.group) {
                            await window.serverFiles.chgrp(fullPath, newGroup);
                        }
                    }

                    overlay.remove();
                    // Refresh to show updated permissions
                    self._clearPaneCache(paneId);
                    self.refreshPane(paneId);
                    if (window.showExperienceNotification) {
                        window.showExperienceNotification('Properties updated', '#4CAF50', 'white', 2000);
                    }
                } catch (err) {
                    if (window.showExperienceNotification) {
                        window.showExperienceNotification('Error: ' + err.message, '#f44336', 'white', 3000);
                    }
                }
            });
            btnsDiv.appendChild(okBtn);

            var cancelBtn = document.createElement('button');
            cancelBtn.textContent = 'Cancel';
            cancelBtn.addEventListener('click', function() { overlay.remove(); });
            btnsDiv.appendChild(cancelBtn);

            box.appendChild(btnsDiv);
            overlay.appendChild(box);
            document.body.appendChild(overlay);

            // Close on Escape
            var escHandler = function(e) {
                if (e.key === 'Escape') {
                    overlay.remove();
                    document.removeEventListener('keydown', escHandler);
                }
            };
            document.addEventListener('keydown', escHandler);
        },

        // ========================
        // PROGRESS
        // ========================
        showProgress: function(title) {
            if (!this.progressOverlay) return;
            this.state.copyFailed = false;
            this.progressOverlay.removeAttribute('data-state');
            this.progressOverlay.style.display = 'flex';
            var titleEl = this.progressOverlay.querySelector('.fm-progress-title');
            if (titleEl) titleEl.textContent = title;
            var cancelBtn = this.progressOverlay.querySelector('.fm-progress-cancel');
            if (cancelBtn) cancelBtn.textContent = 'Cancel';
            this.updateProgress(0, 1, '');
        },

        showCopyError: function(error) {
            if (!this.progressOverlay) return;
            var code = String(error && (error.code || error.message) || 'COPY_FAILED');
            var message = String(error && error.message || code);
            this.state.copyFailed = true;
            this.progressOverlay.dataset.state = 'error';
            this.progressOverlay.style.display = 'flex';
            var titleEl = this.progressOverlay.querySelector('.fm-progress-title');
            if (titleEl) titleEl.textContent = 'Copy failed';
            var filenameEl = this.progressOverlay.querySelector('.fm-progress-filename');
            if (filenameEl) filenameEl.textContent = code;
            var infoEl = this.progressOverlay.querySelector('.fm-progress-info');
            if (infoEl) {
                var phase = String(this.state.copyPhase || 'failed');
                var operationId = String(this.state.copyOperationId || 'unknown');
                var reason = message === code ? code : code + ': ' + message;
                infoEl.textContent = reason + ' - phase ' + phase + ' - operation ' + operationId;
            }
            var cancelBtn = this.progressOverlay.querySelector('.fm-progress-cancel');
            if (cancelBtn) cancelBtn.textContent = 'Close';
        },

        updateProgress: function(current, total, filename) {
            if (!this.progressOverlay) return;
            var pct = total > 0 ? Math.round((current / total) * 100) : 0;
            var bar = this.progressOverlay.querySelector('.fm-progress-bar-inner');
            if (bar) bar.style.width = pct + '%';
            var fnEl = this.progressOverlay.querySelector('.fm-progress-filename');
            if (fnEl) fnEl.textContent = filename || '';
            var infoEl = this.progressOverlay.querySelector('.fm-progress-info');
            if (infoEl) infoEl.textContent = current + ' / ' + total + ' files';
        },

        formatProgressBytes: function(bytes) {
            var value = Math.max(0, Number(bytes) || 0);
            var units = ['B', 'KB', 'MB', 'GB', 'TB'];
            var unitIndex = 0;
            while (value >= 1024 && unitIndex < units.length - 1) {
                value /= 1024;
                unitIndex += 1;
            }
            var decimals = unitIndex === 0 ? 0 : (value >= 100 ? 0 : (value >= 10 ? 1 : 2));
            return value.toFixed(decimals) + ' ' + units[unitIndex];
        },

        updateUploadProgress: function(fileIndex, totalFiles, filename, loadedBytes, totalBytes, state, details) {
            if (!this.progressOverlay) return;
            var safeTotalFiles = Math.max(1, Number(totalFiles) || 1);
            var safeFileIndex = Math.max(0, Number(fileIndex) || 0);
            var safeTotalBytes = Math.max(0, Number(totalBytes) || 0);
            if (safeTotalBytes <= 0) {
                this.updateProgress(safeFileIndex + 1, safeTotalFiles, filename);
                return;
            }
            var safeLoadedBytes = Math.min(Math.max(0, Number(loadedBytes) || 0), safeTotalBytes);
            var overallCurrent = safeFileIndex + (safeLoadedBytes / safeTotalBytes);
            var pct = Math.max(0, Math.min(100, Math.round((overallCurrent / safeTotalFiles) * 100)));
            var bar = this.progressOverlay.querySelector('.fm-progress-bar-inner');
            if (bar) bar.style.width = pct + '%';
            var fnEl = this.progressOverlay.querySelector('.fm-progress-filename');
            if (fnEl) fnEl.textContent = filename || '';
            var infoEl = this.progressOverlay.querySelector('.fm-progress-info');
            if (infoEl) {
                var suffix = '';
                if (state === 'retrying') {
                    var attempt = Math.max(1, Number(details && details.attempt) || 1);
                    var retryNumber = Math.min(1, attempt);
                    suffix = ' - Retrying ' + retryNumber + '/1';
                    if (details && details.error) suffix += ' [' + String(details.error) + ']';
                    if (details && Number(details.retryAfterMs) > 0) {
                        suffix += ' - retry in ' + Math.max(1, Math.ceil(Number(details.retryAfterMs) / 1000)) + ' s';
                    }
                }
                else if (state === 'resync') suffix = ' - resyncing';
                else if (state === 'resumed') suffix = ' - resumed';
                infoEl.textContent = (safeFileIndex + 1) + ' / ' + safeTotalFiles + ' files - ' +
                    this.formatProgressBytes(safeLoadedBytes) + ' / ' + this.formatProgressBytes(safeTotalBytes) +
                    suffix;
            }
        },

        hideProgress: function() {
            this.state.copyFailed = false;
            if (this.progressOverlay) {
                this.progressOverlay.style.display = 'none';
                this.progressOverlay.removeAttribute('data-state');
            }
        },

        // ========================
        // CONTEXT MENU
        // ========================
        showContextMenu: function(x, y, entry, paneId) {
            var self = this;
            this.closeContextMenu();

            var paneState = this.getPaneState(paneId);
            var isServer = paneState.mode === 'server';
            var isVfs = paneState.mode === 'vfs';
            var isDir = entry.isDir;
            var cleanName = entry.name.replace(/\/$/g, '');
            var ext = cleanName.split('.').pop().toLowerCase();
            var isTrashPane = isServer && this.isTrashPath(paneState.path);
            var isVfsTrashPane = isVfs && paneState.path === '.trash';

            var imageExts = ['jpg','jpeg','png','gif','webp','avif','bmp','svg'];
            var audioExts = ['mp3','wav','ogg','flac','aac','m4a','opus','wma'];
            var videoExts = ['mp4','mkv','webm','avi','mov','wmv','mpeg','mpg','m4v'];
            var textExts = ['txt','md','css','js','html','htm','xml','json','csv','log','ini','cfg','conf','yaml','yml','toml','sh','bat','ps1','py','rb','php','c','cpp','h','java','ts','tsx','jsx','sql','env'];
            var isImage = !isDir && imageExts.indexOf(ext) !== -1;
            var isAudio = !isDir && audioExts.indexOf(ext) !== -1;
            var isVideo = !isDir && videoExts.indexOf(ext) !== -1;
            var isMedia = isAudio || isVideo;
            var isPdf = !isDir && ext === 'pdf';
            var isText = !isDir && textExts.indexOf(ext) !== -1;
            var isJson = !isDir && ext === 'json';

            var menu = document.createElement('div');
            menu.className = 'fm-context-menu';

            var items = [];
            var isEmptySpace = !!entry._emptySpace;
            var isMirrorMountedEntry = !!(entry && (entry.mirrorMounted || (entry.mirrorConfig && entry.mirrorConfig.enabled)));

            if (!isEmptySpace) {
            if (isDir) {
                items.push({ label: 'Open', shortcut: 'Enter', action: function() { self.enterDirectory(paneId, entry.name); } });
            } else {
                items.push({ label: 'View', shortcut: 'F3', action: function() { self.doView(); } });
            }
            items.push({ label: 'Copy', shortcut: 'F5', action: function() { self.doCopy(); } });
            if (isServer || isVfs) {
                items.push({ label: 'Move/Rename', shortcut: 'F6', action: function() { self.doMoveRename(); } });
                if (!isDir) {
                    items.push({
                        label: 'Add Shortcut to Desktop',
                        action: function() {
                            var fullPath = isVfs ? self.resolveVfsFilePath(entry, paneId) : self.resolveServerFilePath(entry, paneId);
                            var backend = isVfs ? 'vfs' : 'server';
                            var canonicalPath = (typeof window.canonicalizeStorageBackendPath === 'function')
                                ? window.canonicalizeStorageBackendPath(backend, fullPath)
                                : '';
                            var app = self.inferOpenApp(fullPath, '');
                            if (canonicalPath && typeof window.addStorageFileShortcutToDesktop === 'function') {
                                window.addStorageFileShortcutToDesktop(canonicalPath, app);
                            } else if (!isVfs && typeof window.addServerFileShortcutToDesktop === 'function') {
                                window.addServerFileShortcutToDesktop(fullPath, app);
                            }
                        }
                    });
                    items.push({
                        label: 'Add Shortcut to Start Menu',
                        action: async function() {
                            var fullPath = isVfs ? self.resolveVfsFilePath(entry, paneId) : self.resolveServerFilePath(entry, paneId);
                            var backend = isVfs ? 'vfs' : 'server';
                            var canonicalPath = (typeof window.canonicalizeStorageBackendPath === 'function')
                                ? window.canonicalizeStorageBackendPath(backend, fullPath)
                                : '';
                            var app = self.inferOpenApp(fullPath, '');
                            if (canonicalPath && typeof window.addStorageFileShortcutToStartMenu === 'function') {
                                await window.addStorageFileShortcutToStartMenu(canonicalPath, app);
                            } else if (!isVfs && typeof window.addServerFileShortcutToStartMenu === 'function') {
                                await window.addServerFileShortcutToStartMenu(fullPath, app);
                            }
                        }
                    });
                }
            }
            if (isServer && isTrashPane) {
                items.push({
                    label: 'Restore',
                    action: async function() {
                        try {
                            var fullPath = self.resolveServerFilePath(entry, paneId);
                            var restoredPath = await self.restoreFromTrash(fullPath);
                            if (restoredPath && window.showExperienceNotification) {
                                window.showExperienceNotification('Restored: ' + cleanName, '#4CAF50', 'white', 2200);
                            }
                            self.refreshPane('left');
                            self.refreshPane('right');
                            self.updateQuota();
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Restore error: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
            }
            if (isVfsTrashPane) {
                items.push({
                    label: 'Restore',
                    action: async function() {
                        try {
                            // Use actual IDB key path for restore (not the display name)
                            var actualTrashPath = entry._trashIdbPath || ('.trash/' + cleanName);
                            await window.virtualFS.restoreFromTrash(actualTrashPath);
                            if (window.showExperienceNotification) {
                                window.showExperienceNotification('Restored: ' + (entry.trashedFrom ? entry.trashedFrom.split('/').pop() : cleanName), '#4CAF50', 'white', 2200);
                            }
                            self._clearPaneCache('left');
                            self._clearPaneCache('right');
                            self.refreshPane('left');
                            self.refreshPane('right');
                            self.dispatchTrashStateChanged();
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Restore error: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
            }
            var deleteLabel;
            if (isVfsTrashPane) {
                deleteLabel = 'Delete Permanently';
            } else if (isVfs) {
                deleteLabel = 'Move to Trash';
            } else if (isServer) {
                deleteLabel = isTrashPane ? 'Delete Permanently' : 'Move to Trash';
            } else {
                deleteLabel = 'Delete';
            }
            items.push({
                label: deleteLabel,
                shortcut: 'F8',
                action: function() { self.doDelete(); }
            });
            if ((isServer || isVfs) && !isTrashPane && !isVfsTrashPane) {
                items.push({
                    label: 'Delete Permanently',
                    action: function() { self.doDeletePermanently(); }
                });
            }

            // "Open in..." section
            if (!isDir && (isImage || isText || isJson || isMedia || isPdf)) {
                items.push({ separator: true });

                if (isImage) {
                    items.push({ label: 'Open in Paint', icon: '\uD83C\uDFA8', action: function() { self.openInPaint(entry, paneId); } });
                }
                if (isMedia) {
                    items.push({ label: 'Open in Media Player', icon: '\uD83C\uDFB5', action: function() { self.openInMediaPlayer(entry, paneId); } });
                }
                if (isPdf) {
                    items.push({ label: 'Open in PDF Reader', icon: '\uD83D\uDCD8', action: function() { self.openInPdfReader(entry, paneId); } });
                }
                if (isText || isJson) {
                    items.push({ label: 'Open in Notepad', icon: '\uD83D\uDCDD', action: function() { self.openInNotepad(entry, paneId); } });
                }
                if (isJson) {
                    items.push({ label: 'Load as Character', icon: '\uD83D\uDC64', action: function() { self.openAsCharacter(entry, paneId); } });
                }
            }

            // "Open with [Installed App]" section
            if (!isDir && typeof window.getInstalledApps === 'function') {
                var installedApps = window.getInstalledApps();
                var matchingApps = [];
                var fileExt = ext ? ('.' + ext) : '';
                var fileNameLower = String(this.getEntryDisplayName(entry) || '').toLowerCase();
                installedApps.forEach(function(iapp) {
                    if (!Array.isArray(iapp.fileTypes) || iapp.fileTypes.length === 0) return;
                    var matches = iapp.fileTypes.some(function(ft) {
                        ft = String(ft || '').toLowerCase();
                        if (ft.startsWith('.')) return ft === fileExt || fileNameLower.endsWith(ft);
                        return false;
                    });
                    if (matches) matchingApps.push(iapp);
                });
                if (matchingApps.length > 0) {
                    items.push({ separator: true });
                    matchingApps.forEach(function(iapp) {
                        items.push({
                            label: 'Open with ' + iapp.name,
                            icon: '\uD83D\uDCE6',
                            action: (function(appRef) {
                                return function() { self.openInHostedApp(entry, paneId, appRef); };
                            })(iapp)
                        });
                    });
                }
            }
            // Mirror management actions
            if (isVfs && !isVfsTrashPane && !entry._vault && isMirrorMountedEntry && window.mirrorMountManager) {
                items.push({ separator: true });
                items.push({
                    label: 'Mirror Flush Root',
                    action: async function() {
                        self.closeContextMenu();
                        try {
                            var path = self.resolveVfsFilePath(entry, paneId);
                            var found = await window.mirrorMountManager.findRootForPath(path);
                            if (!found || !found.path) throw new Error('Not mirrored');
                            await window.mirrorMountManager.flushDirty(found.path, { reason: 'file-manager-context' });
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror root flushed', '#4CAF50', 'white', 2000);
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror flush failed: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
                items.push({
                    label: 'Mirror Refresh Root',
                    action: async function() {
                        self.closeContextMenu();
                        try {
                            var path = self.resolveVfsFilePath(entry, paneId);
                            var found = await window.mirrorMountManager.findRootForPath(path);
                            if (!found || !found.path) throw new Error('Not mirrored');
                            await window.mirrorMountManager.refreshManifest(found.path, { hydratePinned: true, reason: 'file-manager-context' });
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror root refreshed', '#4CAF50', 'white', 2000);
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror refresh failed: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
                items.push({
                    label: 'Mirror Toggle Local Only',
                    action: async function() {
                        self.closeContextMenu();
                        try {
                            var path = self.resolveVfsFilePath(entry, paneId);
                            var status = await window.mirrorMountManager.getPathStatus(path);
                            if (!status || !status.rootPath) throw new Error('Not mirrored');
                            if (status.isRoot) throw new Error('Use root controls for the mirror root itself');
                            await window.mirrorMountManager.setExcluded(status.rootPath, status.relPath, !status.excluded);
                            if (window.showExperienceNotification) {
                                window.showExperienceNotification(status.excluded ? 'Sync to server enabled' : 'Marked local only', '#4CAF50', 'white', 2200);
                            }
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror toggle failed: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
                items.push({
                    label: 'Mirror Download Now',
                    action: async function() {
                        self.closeContextMenu();
                        try {
                            var path = self.resolveVfsFilePath(entry, paneId);
                            var status = await window.mirrorMountManager.getPathStatus(path);
                            if (!status || !status.rootPath) throw new Error('Not mirrored');
                            if (status.isRoot || status.isDir) throw new Error('Select a mirrored file');
                            await window.mirrorMountManager.downloadPath(path);
                            if (window.showExperienceNotification) {
                                window.showExperienceNotification('Mirror file cached', '#4CAF50', 'white', 2200);
                            }
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror download failed: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
                items.push({
                    label: 'Mirror Pin / Unpin',
                    action: async function() {
                        self.closeContextMenu();
                        try {
                            var path = self.resolveVfsFilePath(entry, paneId);
                            var status = await window.mirrorMountManager.getPathStatus(path);
                            if (!status || !status.rootPath) throw new Error('Not mirrored');
                            if (status.isRoot || status.isDir) throw new Error('Select a mirrored file');
                            await window.mirrorMountManager.setPinnedPath(path, !status.pinned);
                            if (window.showExperienceNotification) {
                                window.showExperienceNotification(status.pinned ? 'Mirror pin removed' : 'Mirror file pinned', '#4CAF50', 'white', 2200);
                            }
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror pin update failed: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
                items.push({
                    label: 'Mirror Toggle Remote Only',
                    action: async function() {
                        self.closeContextMenu();
                        try {
                            var path = self.resolveVfsFilePath(entry, paneId);
                            var status = await window.mirrorMountManager.getPathStatus(path);
                            if (!status || !status.rootPath) throw new Error('Not mirrored');
                            if (status.isRoot || status.isDir) throw new Error('Select a mirrored file');
                            await window.mirrorMountManager.setRemoteOnlyPath(path, !status.remoteOnly);
                            if (window.showExperienceNotification) {
                                window.showExperienceNotification(status.remoteOnly ? 'Mirror caching allowed' : 'Mirror file set remote-only', '#4CAF50', 'white', 2200);
                            }
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror cache mode update failed: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
                items.push({
                    label: 'Mirror Toggle Root Auto Flush',
                    action: async function() {
                        self.closeContextMenu();
                        try {
                            var path = self.resolveVfsFilePath(entry, paneId);
                            var found = await window.mirrorMountManager.findRootForPath(path);
                            if (!found || !found.path) throw new Error('Not mirrored');
                            var rootStatus = await window.mirrorMountManager.getRootStatus(found.path);
                            await window.mirrorMountManager.setRootOptions(found.path, { autoFlush: !rootStatus.autoFlush });
                            if (window.showExperienceNotification) {
                                window.showExperienceNotification(rootStatus.autoFlush ? 'Root auto flush paused' : 'Root auto flush resumed', '#4CAF50', 'white', 2200);
                            }
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror root update failed: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
                items.push({
                    label: 'Mirror Cycle Root Priority',
                    action: async function() {
                        self.closeContextMenu();
                        try {
                            var path = self.resolveVfsFilePath(entry, paneId);
                            var found = await window.mirrorMountManager.findRootForPath(path);
                            if (!found || !found.path) throw new Error('Not mirrored');
                            var rootStatus = await window.mirrorMountManager.cycleRootPriority(found.path);
                            if (window.showExperienceNotification) {
                                window.showExperienceNotification('Root priority: ' + (rootStatus && rootStatus.priorityLabel ? rootStatus.priorityLabel : 'updated'), '#4CAF50', 'white', 2200);
                            }
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror priority update failed: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
                items.push({
                    label: 'Mirror Trim Root Cache',
                    action: async function() {
                        self.closeContextMenu();
                        try {
                            var path = self.resolveVfsFilePath(entry, paneId);
                            var found = await window.mirrorMountManager.findRootForPath(path);
                            if (!found || !found.path) throw new Error('Not mirrored');
                            await window.mirrorMountManager.trimCache(found.path, { aggressive: true, reason: 'file-manager-context' });
                            if (window.showExperienceNotification) {
                                window.showExperienceNotification('Mirror cache trimmed', '#4CAF50', 'white', 2200);
                            }
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror trim failed: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
            } else if (isVfs && isDir && !isVfsTrashPane && window.dirMirror && !entry._vault) {
                items.push({ separator: true });
                items.push({
                    label: 'Enable Mirror Root',
                    action: async function() {
                        self.closeContextMenu();
                        var dirPath = self.resolveVfsFilePath(entry, paneId);
                        try {
                            var meta = await window.virtualFS.getMetadata(dirPath);
                            if (meta && meta.mirrorConfig && meta.mirrorConfig.enabled) {
                                self.showInlineConfirm(paneId, 'Disable mirror for "' + cleanName + '"?', async function() {
                                    await window.dirMirror.disableMirror(dirPath);
                                    if (window.showExperienceNotification) window.showExperienceNotification('Mirror disabled', '#4CAF50', 'white', 2000);
                                });
                            } else {
                                await window.dirMirror.enableMirror(dirPath, { mode: 'push' });
                                if (window.showExperienceNotification) window.showExperienceNotification('Mirror root enabled', '#4CAF50', 'white', 2000);
                            }
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Mirror error: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
            }

            // Compress / Archive section (server pane, files only)
            if (isServer && !isDir) {
                items.push({ separator: true });
                var isTarBr = cleanName.toLowerCase().endsWith('.tar.br');
                var isBr = !isTarBr && ext === 'br';

                if (isTarBr) {
                    items.push({ label: 'Extract archive', action: function() { self.doExtractTarBr(entry, paneId); } });
                } else if (isBr) {
                    items.push({ label: 'Decompress (.br)', action: function() { self.doDecompressBr(entry, paneId); } });
                } else {
                    items.push({ label: 'Compress (.br)', action: function() { self.doCompressBr(paneId); } });
                }
                // Always offer archive when multiple files are selected
                var selectedEntries = self.getSelectedEntries(paneId);
                var selectedFiles = selectedEntries.filter(function(e) { return !e.isDir; });
                if (selectedFiles.length > 1) {
                    items.push({ label: 'Archive (.tar.br)', action: function() { self.doArchiveTarBr(paneId); } });
                }

                // .capp app package install
                var isCapp = cleanName.toLowerCase().endsWith('.capp');
                if (isCapp) {
                    items.push({ separator: true });
                    items.push({ label: 'Install App Package', action: function() { self.doInstallCapp(entry, paneId); } });
                }
            }

            // ZIP compress/extract (server pane)
            if (isServer && typeof JSZip !== 'undefined') {
                var isZip = !isDir && ext === 'zip';
                var zipSelected = self.getSelectedEntries(paneId);
                var showZipCompress = isDir || !isZip;
                if (showZipCompress || isZip) {
                    items.push({ separator: true });
                    if (isZip) {
                        items.push({ label: 'Extract .zip', action: function() { self.doExtractZip(entry, paneId); } });
                    }
                    if (showZipCompress) {
                        if (zipSelected.length > 1) {
                            items.push({ label: 'Compress to .zip (' + zipSelected.length + ' items)', action: function() { self.doCompressZipSelection(paneId); } });
                        } else if (isDir) {
                            items.push({ label: 'Compress to .zip', action: function() { self.doCompressZip(entry, paneId); } });
                        } else {
                            items.push({ label: 'Compress to .zip', action: function() { self.doCompressZipSelection(paneId); } });
                        }
                    }
                }
            }

            // Version History (VFS non-directory files, not in trash)
            if (isVfs && !isDir && !isVfsTrashPane) {
                items.push({ separator: true });
                items.push({
                    label: 'Version History',
                    action: async function() {
                        self.closeContextMenu();
                        var filePath = self.resolveVfsFilePath(entry, paneId);
                        try {
                            var versions = await window.virtualFS.getVersions(filePath);
                            if (versions.length === 0) {
                                if (window.showCustomAlert) await window.showCustomAlert('No previous versions for this file.', { title: 'Version History', icon: '\uD83D\uDCC4' });
                                return;
                            }
                            if (window.showVersionHistoryDialog) {
                                await window.showVersionHistoryDialog(filePath, versions, function() {
                                    self._clearPaneCache('left');
                                    self._clearPaneCache('right');
                                    self.refreshPane('left');
                                    self.refreshPane('right');
                                });
                            }
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Version history error: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
            }

            } // end if (!isEmptySpace)

            // VFS Trash operations
            if (isVfs && paneState.path === '.trash') {
                items.push({ separator: true });
                items.push({
                    label: 'Empty Trash',
                    action: async function() {
                        self.closeContextMenu();
                        self.showInlineConfirm(paneId, 'Permanently delete all items in Trash?', async function() {
                            self.showProgress('Emptying Trash...');
                            try {
                                var count = await window.virtualFS.emptyTrash();
                                self.hideProgress();
                                if (window.showExperienceNotification) {
                                    window.showExperienceNotification('Trash emptied (' + count + ' items)', '#4CAF50', 'white', 2200);
                                }
                            } catch (err) {
                                self.hideProgress();
                                if (window.showExperienceNotification) {
                                    window.showExperienceNotification('Empty trash error: ' + err.message, '#f44336', 'white', 3000);
                                }
                            }
                            self._clearPaneCache('left');
                            self._clearPaneCache('right');
                            self.refreshPane('left');
                            self.refreshPane('right');
                            self.dispatchTrashStateChanged();
                        });
                    }
                });
            }

            // Vault operations (VFS only)
            if (isVfs && window.vaultManager) {
                var anyUnlocked = window.vaultManager.isUnlocked();
                var showCreate = paneState.path === '' || paneState.path === 'Vaults';
                var hasVaultItems = showCreate || anyUnlocked;
                if (hasVaultItems) items.push({ separator: true });
                // Create vault (on root or Vaults/)
                if (showCreate) {
                    items.push({
                        label: 'Create Encrypted Vault',
                        action: async function() {
                            self.closeContextMenu();
                            var setup = await window.showVaultSetupDialog();
                            if (!setup) return;
                            try {
                                var result = await window.vaultManager.createVault(setup.name, setup.password);
                                await window.showRecoveryKeyDialog(result.recoveryKey);
                                self._clearPaneCache(paneId);
                                self.refreshPane(paneId);
                            } catch (err) {
                                if (window.showCustomAlert) await window.showCustomAlert('Failed to create vault: ' + err.message, { title: 'Error', type: 'danger' });
                            }
                        }
                    });
                }
                // Lock / Change Password — available anywhere in VFS when any vault is unlocked
                if (anyUnlocked) {
                    items.push({
                        label: 'Lock Vaults',
                        action: function() {
                            self.closeContextMenu();
                            window.vaultManager.lockVaults();
                            self._clearPaneCache(paneId);
                            self.refreshPane(paneId);
                            if (window.showExperienceNotification) window.showExperienceNotification('Vaults locked', '#FF9800', 'white', 2000);
                        }
                    });
                    items.push({
                        label: 'Change Password',
                        action: async function() {
                            self.closeContextMenu();
                            var pwData = await window.showChangePasswordDialog();
                            if (!pwData) return;
                            try {
                                var ok = await window.vaultManager.changePassword(pwData.oldPassword, pwData.newPassword);
                                if (ok) {
                                    if (window.showCustomAlert) await window.showCustomAlert('Password changed successfully.', { title: 'Success', type: 'success', icon: '\u2705' });
                                } else {
                                    if (window.showCustomAlert) await window.showCustomAlert('Incorrect current password.', { title: 'Error', type: 'danger' });
                                }
                            } catch (err) {
                                if (window.showCustomAlert) await window.showCustomAlert('Failed: ' + err.message, { title: 'Error', type: 'danger' });
                            }
                        }
                    });
                }
                // Delete vault — available when any vault is unlocked
                if (anyUnlocked) {
                    items.push({
                        label: 'Delete Vault',
                        action: async function() {
                            self.closeContextMenu();
                            // Determine which vault: from entry, current path, or list
                            var vault = entry._vault || null;
                            if (!vault && paneState.path.indexOf('Vaults/') === 0) {
                                try { vault = await window.vaultManager.getVaultForPath(paneState.path); } catch (e) {}
                            }
                            if (!vault) {
                                // Fall back to listing unlocked vaults
                                try {
                                    var allVaults = await window.vaultManager.listVaults();
                                    var unlocked = allVaults.filter(function(v) { return !v.locked; });
                                    if (unlocked.length === 1) {
                                        vault = unlocked[0];
                                    } else if (unlocked.length > 1) {
                                        // Let user pick which vault to delete
                                        var names = unlocked.map(function(v) { return v.name; });
                                        var choice = await window.showCustomAlert('Which vault do you want to delete?\n\n' + names.map(function(n, i) { return (i + 1) + '. ' + n; }).join('\n'), { title: 'Select Vault', type: 'info' });
                                        // For now, if multiple, just use the first
                                        vault = unlocked[0];
                                    }
                                } catch (e) {}
                            }
                            if (!vault) return;
                            var pw = await window.showVaultDeleteConfirmDialog(vault.name);
                            if (!pw) return;
                            try {
                                await window.vaultManager.deleteVault(vault.id, pw);
                                self._clearPaneCache(paneId);
                                self.navigateVfs(paneId, paneState.path.indexOf('Vaults') === 0 ? '' : paneState.path);
                                if (window.showExperienceNotification) window.showExperienceNotification('Vault deleted', '#f44336', 'white', 2000);
                            } catch (err) {
                                if (window.showCustomAlert) await window.showCustomAlert('Failed: ' + err.message, { title: 'Error', type: 'danger' });
                            }
                        }
                    });
                }
                // --- Vault sync operations ---
                var isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;

                // Sync to Server — vault unlocked + logged in
                if (anyUnlocked && isLoggedIn && window.vaultSync) {
                    items.push({
                        label: 'Sync to Remote',
                        action: async function() {
                            self.closeContextMenu();
                            var vault = await self._resolveVault(entry, paneState);
                            if (!vault) return;
                            try {
                        var progress = window.showSyncProgressDialog ? window.showSyncProgressDialog('Syncing to remote...') : null;
                                var result = await window.vaultSync.pushVault(vault.id, function(cur, total, name) {
                                    if (progress) progress.update(cur, total, name);
                                });
                                if (progress) progress.close();
                                if (window.showExperienceNotification) {
                                    window.showExperienceNotification(
                                        'Pushed ' + result.pushed + ', skipped ' + result.skipped +
                                        (result.deleted ? ', deleted ' + result.deleted : ''),
                                        '#4CAF50', 'white', 3000
                                    );
                                }
                            } catch (err) {
                                if (window.showCustomAlert) await window.showCustomAlert('Sync failed: ' + err.message, { title: 'Error', type: 'danger' });
                            }
                        }
                    });
                }

                // Restore from Server — logged in (works even with no local vaults)
                if (isLoggedIn && window.vaultSync) {
                    items.push({
                        label: 'Restore from Remote',
                        action: async function() {
                            self.closeContextMenu();
                            try {
                                var remoteVaults = await window.vaultSync.listRemoteVaults();
                                if (!remoteVaults || remoteVaults.length === 0) {
                        if (window.showCustomAlert) await window.showCustomAlert('No vaults found on remote.', { title: 'Info', type: 'info' });
                                    return;
                                }
                                var selected = window.showVaultPullDialog ? await window.showVaultPullDialog(remoteVaults) : null;
                                if (!selected) return;
                                var pw = await window.showVaultPasswordDialog('Enter vault password');
                                if (!pw) return;
                        var progress = window.showSyncProgressDialog ? window.showSyncProgressDialog('Restoring from remote...') : null;
                                var result = await window.vaultSync.pullVault(selected.vaultId, pw, function(cur, total, name) {
                                    if (progress) progress.update(cur, total, name);
                                });
                                if (progress) progress.close();
                                self._clearPaneCache(paneId);
                                self.refreshPane(paneId);
                                if (window.showExperienceNotification) {
                                    window.showExperienceNotification(
                                        'Restored ' + result.pulled + ' files',
                                        '#4CAF50', 'white', 3000
                                    );
                                }
                            } catch (err) {
                                if (window.showCustomAlert) await window.showCustomAlert('Restore failed: ' + err.message, { title: 'Error', type: 'danger' });
                            }
                        }
                    });
                }

                // Export Vault — vault unlocked
                if (anyUnlocked && window.vaultSync) {
                    items.push({
                        label: 'Export Vault',
                        action: async function() {
                            self.closeContextMenu();
                            var vault = await self._resolveVault(entry, paneState);
                            if (!vault) return;
                            try {
                                var bundle = await window.vaultSync.exportVaultBundle(vault.id);
                                var blob = new Blob([bundle], { type: 'application/octet-stream' });
                                var url = URL.createObjectURL(blob);
                                var a = document.createElement('a');
                                a.href = url;
                                a.download = (vault.name || 'vault') + '.vault.br';
                                document.body.appendChild(a);
                                a.click();
                                document.body.removeChild(a);
                                URL.revokeObjectURL(url);
                                if (window.showExperienceNotification) window.showExperienceNotification('Vault exported', '#4CAF50', 'white', 2000);
                            } catch (err) {
                                if (window.showCustomAlert) await window.showCustomAlert('Export failed: ' + err.message, { title: 'Error', type: 'danger' });
                            }
                        }
                    });
                }

                // Import Vault — always available in VFS
                if (window.vaultSync) {
                    items.push({
                        label: 'Import Vault',
                        action: async function() {
                            self.closeContextMenu();
                            var input = document.createElement('input');
                            input.type = 'file';
                            input.accept = '.vault.br,.br';
                            input.onchange = async function() {
                                if (!input.files || !input.files[0]) return;
                                var file = input.files[0];
                                var pw = await window.showVaultPasswordDialog('Enter vault password');
                                if (!pw) return;
                                try {
                                    var arrayBuf = await file.arrayBuffer();
                                    var result = await window.vaultSync.importVaultBundle(new Uint8Array(arrayBuf), pw);
                                    self._clearPaneCache(paneId);
                                    self.refreshPane(paneId);
                                    if (window.showExperienceNotification) {
                                        window.showExperienceNotification('Imported vault: ' + result.name, '#4CAF50', 'white', 3000);
                                    }
                                } catch (err) {
                                    if (window.showCustomAlert) await window.showCustomAlert('Import failed: ' + err.message, { title: 'Error', type: 'danger' });
                                }
                            };
                            input.click();
                        }
                    });
                }

                // --- Shared Vault operations ---
                // Share Vault (owner only, vault unlocked, on vault directory)
                if (anyUnlocked && !isEmptySpace && isDir && entry._vault && !entry._vaultLocked) {
                    var shareVault = entry._vault;
                    items.push({
                        label: 'Share Vault...',
                        action: async function() {
                            self.closeContextMenu();
                            if (window.showVaultShareDialog) {
                                await window.showVaultShareDialog(shareVault.id, shareVault.name);
                            }
                        }
                    });
                    items.push({
                        label: 'Manage Access',
                        action: async function() {
                            self.closeContextMenu();
                            if (window.showVaultAccessDialog) {
                                await window.showVaultAccessDialog(shareVault.id, shareVault.name);
                            }
                        }
                    });
                }

                // Import Shared Vault — always available in VFS
                items.push({
                    label: 'Import Shared Vault',
                    action: async function() {
                        self.closeContextMenu();
                        if (window.showVaultImportShareDialog) {
                            var result = await window.showVaultImportShareDialog();
                            if (result) {
                                self._clearPaneCache(paneId);
                                self.refreshPane(paneId);
                            }
                        }
                    }
                });
            }

            // Select all
            items.push({ separator: true });
            items.push({ label: 'Select All', shortcut: 'Ctrl+A', action: function() { self.selectAll(paneId); } });
            items.push({ label: 'Refresh', shortcut: 'Ctrl+R', action: function() { self.refreshBothPanes(); } });
            if (isVfs) {
                items.push({ label: 'Search Files', shortcut: 'Ctrl+F', action: function() { self.showVfsSearch(paneId); } });
            }

            // Properties (server & VFS, not empty space)
            if (!isEmptySpace && (isServer || isVfs)) {
                items.push({ separator: true });
                items.push({ label: 'Properties', action: function() { self.showPropertiesDialog(entry, paneId); } });
            }

            items.forEach(function(item) {
                if (item.separator) {
                    var sep = document.createElement('div');
                    sep.className = 'fm-context-menu-separator';
                    menu.appendChild(sep);
                    return;
                }
                var el = document.createElement('div');
                el.className = 'fm-context-menu-item';
                var labelText = '';
                if (item.icon) labelText += item.icon + ' ';
                labelText += item.label;
                el.textContent = labelText;
                if (item.shortcut) {
                    var sc = document.createElement('span');
                    sc.className = 'fm-ctx-shortcut';
                    sc.textContent = item.shortcut;
                    el.appendChild(sc);
                }
                el.addEventListener('click', function(e) {
                    e.stopPropagation();
                    self.closeContextMenu();
                    if (item.action) item.action();
                });
                menu.appendChild(el);
            });

            document.body.appendChild(menu);

            // Position: ensure stays on screen
            var rect = menu.getBoundingClientRect();
            if (x + rect.width > window.innerWidth) x = window.innerWidth - rect.width - 4;
            if (y + rect.height > window.innerHeight) y = window.innerHeight - rect.height - 4;
            if (x < 0) x = 0;
            if (y < 0) y = 0;
            menu.style.left = x + 'px';
            menu.style.top = y + 'px';

            this._contextMenu = menu;
            // Close on click outside
            var closeFn = function(e) {
                if (!menu.contains(e.target)) {
                    self.closeContextMenu();
                    document.removeEventListener('mousedown', closeFn);
                }
            };
            setTimeout(function() { document.addEventListener('mousedown', closeFn); }, 0);
        },

        closeContextMenu: function() {
            if (this._contextMenu) {
                this._contextMenu.remove();
                this._contextMenu = null;
            }
        },

        // ========================
        // OPEN IN... ACTIONS
        // ========================
        openInPaint: async function(entry, paneId) {
            var cleanName = this.getEntryDisplayName(entry);
            var base64Content;
            var sourceInfo = null;
            var paneState = this.getPaneState(paneId);
            var isVfsSource = !!(entry && entry._vfsFullPath) || (paneState && paneState.mode === 'vfs');
            var recentBackend = '';
            var recentPath = '';

            if (entry._localFile) {
                // Local file - read as data URL
                base64Content = await this.fileToBase64(entry._localFile);
            } else if (isVfsSource) {
                var vfsPath = this.resolveVfsFilePath(entry, paneId);
                try {
                    var vfsResult = await window.virtualFS.read(vfsPath);
                    var vfsData = vfsResult.data;
                    if (vfsData instanceof ArrayBuffer) {
                        var vfsBytes = new Uint8Array(vfsData);
                        var vfsBinary = '';
                        for (var vi = 0; vi < vfsBytes.length; vi++) vfsBinary += String.fromCharCode(vfsBytes[vi]);
                        base64Content = btoa(vfsBinary);
                    } else if (vfsData instanceof Uint8Array) {
                        var vfsBinaryView = '';
                        for (var vv = 0; vv < vfsData.length; vv++) vfsBinaryView += String.fromCharCode(vfsData[vv]);
                        base64Content = btoa(vfsBinaryView);
                    } else {
                        base64Content = btoa(unescape(encodeURIComponent(String(vfsData))));
                    }
                    sourceInfo = {
                        destination: 'home',
                        vfsPath: vfsPath,
                        canonicalPath: (typeof window.canonicalizeStorageBackendPath === 'function')
                            ? (window.canonicalizeStorageBackendPath('vfs', vfsPath) || '')
                            : ''
                    };
                    recentBackend = 'vfs';
                    recentPath = vfsPath;
                } catch (err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Read error: ' + err.message, '#f44336', 'white', 3000);
                    return;
                }
            } else {
                // Server file - download
                var filePath = this.resolveServerFilePath(entry, paneId);
                try {
                    var result = await window.serverFiles.downloadFile(filePath);
                    base64Content = result.content;
                    sourceInfo = {
                        destination: 'server',
                        serverPath: filePath,
                        canonicalPath: (typeof window.canonicalizeStorageBackendPath === 'function')
                            ? (window.canonicalizeStorageBackendPath('server', filePath) || '')
                            : ''
                    };
                    recentBackend = 'server';
                    recentPath = filePath;
                } catch (err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Download error: ' + err.message, '#f44336', 'white', 3000);
                    return;
                }
            }

            if (recentBackend && recentPath) {
                this.recordRecentStorageDocument(recentBackend, recentPath, 'paint', 'file-manager');
            }

            // Create new Paint instance and load image
            if (typeof window.createPaintInstance === 'function') {
                var info = await window.createPaintInstance();
                if (info && info.panel && info.instanceId) {
                    if (typeof window.paintLoadBase64Image === 'function') {
                        await window.paintLoadBase64Image(info.panel, info.instanceId, base64Content, cleanName, sourceInfo);
                    }
                }
            }
        },

        openInMediaPlayer: async function(entry, paneId) {
            var cleanName = this.getEntryDisplayName(entry) || 'media';
            var paneState = this.getPaneState(paneId);
            var isVfsSource = !!(entry && entry._vfsFullPath) || (paneState && paneState.mode === 'vfs');
            var maxDirectReadBytes = 64 * 1024 * 1024;

            if (entry._localFile) {
                if (typeof window.openMediaPlayerFromFile === 'function') {
                    window.openMediaPlayerFromFile(entry._localFile, cleanName);
                    return;
                }
                if (window.showExperienceNotification) {
                    window.showExperienceNotification('Media Player is not available.', '#FF9800', 'white', 2500);
                }
                return;
            }

            try {
                var fileBlob;
                var filePath = '';
                var backend = '';
                if (isVfsSource) {
                    filePath = this.resolveVfsFilePath(entry, paneId);
                    backend = 'vfs';
                    this.logDiagnostic('media-open-start', {
                        backend: backend,
                        path: filePath,
                        name: cleanName,
                        size: Number(entry && entry.size || 0) || 0
                    });
                    if (typeof window.openMediaPlayerFromSource === 'function') {
                        var directHomeUrl = this.getHomeDirectFileUrl(filePath);
                        if (directHomeUrl) {
                            await this.ensureMirroredPathFlushed(filePath, {
                                route: 'direct_home_url',
                                size: Number(entry && entry.size || 0) || 0
                            });
                            var initialDirectProbe = await this.probeDirectStreamUrl(directHomeUrl, {
                                backend: backend,
                                path: filePath,
                                route: 'direct_home_url'
                            });
                            if (initialDirectProbe.ok) {
                                this.logDiagnostic('media-open-route', {
                                    backend: backend,
                                    path: filePath,
                                    route: 'direct_home_url',
                                    url: directHomeUrl
                                });
                                window.openMediaPlayerFromSource(directHomeUrl, {
                                    fileName: cleanName,
                                    mimeType: this.inferMimeFromPath(cleanName),
                                    sourceLabel: 'home',
                                    recentSource: 'file-manager'
                                });
                                this.recordRecentStorageDocument(backend, filePath, 'media', 'file-manager');
                                return;
                            }
                        }
                    }
                    var declaredSize = Math.max(0, Number(entry && entry.size) || 0);
                    if ((!declaredSize || !isFinite(declaredSize)) && window.virtualFS && typeof window.virtualFS.getMetadata === 'function') {
                        try {
                            var mediaMeta = await window.virtualFS.getMetadata(filePath);
                            declaredSize = Math.max(0, Number(mediaMeta && mediaMeta.size) || 0);
                        } catch (_metaErr) {}
                    }
                    if (
                        declaredSize > maxDirectReadBytes &&
                        typeof window.openMediaPlayerFromSource === 'function'
                    ) {
                        var preemptiveDirectHomeUrl = this.getHomeDirectFileUrl(filePath);
                        if (preemptiveDirectHomeUrl) {
                            await this.ensureMirroredPathFlushed(filePath, {
                                route: 'direct_home_url_large',
                                size: declaredSize
                            });
                            var largeDirectProbe = await this.probeDirectStreamUrl(preemptiveDirectHomeUrl, {
                                backend: backend,
                                path: filePath,
                                route: 'direct_home_url_large',
                                size: declaredSize
                            });
                            if (largeDirectProbe.ok) {
                                this.logDiagnostic('media-open-route', {
                                    backend: backend,
                                    path: filePath,
                                    route: 'direct_home_url_large',
                                    size: declaredSize,
                                    url: preemptiveDirectHomeUrl
                                });
                                window.openMediaPlayerFromSource(preemptiveDirectHomeUrl, {
                                    fileName: cleanName,
                                    mimeType: this.inferMimeFromPath(cleanName),
                                    sourceLabel: 'home',
                                    recentSource: 'file-manager'
                                });
                                this.recordRecentStorageDocument(backend, filePath, 'media', 'file-manager');
                                return;
                            }
                        }
                    }
                    try {
                        var vfsBlobResult = await this.readVfsBlob(filePath, this.inferMimeFromPath(cleanName));
                        fileBlob = vfsBlobResult.blob;
                        this.logDiagnostic('media-open-route', {
                            backend: backend,
                            path: filePath,
                            route: 'readBlob',
                            blobSize: Number(fileBlob && fileBlob.size || 0) || 0,
                            blobType: String(fileBlob && fileBlob.type || '')
                        });
                    } catch (vfsReadErr) {
                        var vfsReadMessage = vfsReadErr && vfsReadErr.message ? String(vfsReadErr.message) : '';
                        var isLargeVfsMedia = /too large to load into (app )?memory/i.test(vfsReadMessage);
                        this.logDiagnostic('media-open-route', {
                            backend: backend,
                            path: filePath,
                            route: 'readBlob-error',
                            error: vfsReadMessage
                        });
                        if (
                            isLargeVfsMedia &&
                            typeof window.openMediaPlayerFromSource === 'function'
                        ) {
                            var directHomeMediaUrl = this.getHomeDirectFileUrl(filePath);
                            if (directHomeMediaUrl) {
                                await this.ensureMirroredPathFlushed(filePath, {
                                    route: 'direct_home_url_after_readBlob_error',
                                    size: declaredSize
                                });
                                var fallbackDirectProbe = await this.probeDirectStreamUrl(directHomeMediaUrl, {
                                    backend: backend,
                                    path: filePath,
                                    route: 'direct_home_url_after_readBlob_error',
                                    size: declaredSize
                                });
                                if (fallbackDirectProbe.ok) {
                                    this.logDiagnostic('media-open-route', {
                                        backend: backend,
                                        path: filePath,
                                        route: 'direct_home_url_after_readBlob_error',
                                        url: directHomeMediaUrl
                                    });
                                    window.openMediaPlayerFromSource(directHomeMediaUrl, {
                                        fileName: cleanName,
                                        mimeType: this.inferMimeFromPath(cleanName),
                                        sourceLabel: 'home',
                                        recentSource: 'file-manager'
                                    });
                                    if (filePath) {
                                        this.recordRecentStorageDocument(backend, filePath, 'media', 'file-manager');
                                    }
                                    return;
                                }
                            }
                        }
                        throw vfsReadErr;
                    }
                } else {
                    filePath = this.resolveServerFilePath(entry, paneId);
                    if (typeof window.openMediaPlayerFromSource === 'function') {
                        var directMediaUrl = this.getServerDirectFileUrl(filePath);
                        if (directMediaUrl) {
                            window.openMediaPlayerFromSource(directMediaUrl, {
                                fileName: cleanName,
                                mimeType: this.inferMimeFromPath(cleanName),
                                sourceLabel: 'server',
                                serverPath: filePath,
                                recentSource: 'file-manager'
                            });
                            this.recordRecentStorageDocument('server', filePath, 'media', 'file-manager');
                            return;
                        }
                    }
                    var result = await window.serverFiles.downloadFile(filePath, { responseType: 'blob' });
                    fileBlob = result.blob instanceof Blob ? result.blob : new Blob([result.blob || []], { type: this.inferMimeFromPath(cleanName) });
                    backend = 'server';
                }
                var mediaFile = (typeof File === 'function')
                    ? new File([fileBlob], cleanName, {
                        type: (fileBlob && fileBlob.type && fileBlob.type !== 'application/octet-stream')
                            ? fileBlob.type
                            : (this.inferMimeFromPath(cleanName) || 'application/octet-stream')
                    })
                    : fileBlob;

                if (typeof window.openMediaPlayerFromFile === 'function') {
                    this.logDiagnostic('media-open-route', {
                        backend: backend || 'local',
                        path: filePath,
                        route: 'object_url_file',
                        fileType: String(mediaFile && mediaFile.type || fileBlob && fileBlob.type || '')
                    });
                    window.openMediaPlayerFromFile(mediaFile, cleanName);
                    if (filePath) {
                        this.recordRecentStorageDocument(backend, filePath, 'media', 'file-manager');
                    }
                } else {
                    var mediaUrl = URL.createObjectURL(fileBlob);
                    window.open(mediaUrl, '_blank');
                    if (filePath) {
                        this.recordRecentStorageDocument(backend, filePath, 'media', 'file-manager');
                    }
                }
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Download error: ' + err.message, '#f44336', 'white', 3000);
            }
        },

        openInPdfReader: async function(entry, paneId) {
            var cleanName = this.getEntryDisplayName(entry) || 'document.pdf';
            var paneState = this.getPaneState(paneId);
            var isVfsSource = !!(entry && entry._vfsFullPath) || (paneState && paneState.mode === 'vfs');

            if (entry._localFile) {
                if (typeof window.openPdfReaderFromFile === 'function') {
                    await window.openPdfReaderFromFile(entry._localFile, cleanName);
                    return;
                }
                if (window.showExperienceNotification) {
                    window.showExperienceNotification('PDF Reader is not available.', '#FF9800', 'white', 2500);
                }
                return;
            }

            try {
                var fileBlob;
                var filePath = '';
                var backend = '';
                if (isVfsSource) {
                    filePath = this.resolveVfsFilePath(entry, paneId);
                    backend = 'vfs';
                    if (typeof window.openPdfReaderFromSource === 'function') {
                        var directHomePdfUrl = this.getHomeDirectFileUrl(filePath);
                        if (directHomePdfUrl) {
                            await window.openPdfReaderFromSource(directHomePdfUrl, {
                                displayName: cleanName,
                                sourceLabel: 'home',
                                recentReference: filePath,
                                recentSource: 'file-manager'
                            });
                            this.recordRecentStorageDocument('vfs', filePath, 'pdf', 'file-manager');
                            return;
                        }
                    }
                    var vfsBlobResult = await this.readVfsBlob(filePath, 'application/pdf');
                    fileBlob = vfsBlobResult.blob;
                } else {
                    filePath = this.resolveServerFilePath(entry, paneId);
                    if (typeof window.openPdfReaderFromSource === 'function') {
                        var directPdfUrl = this.getServerDirectFileUrl(filePath);
                        if (directPdfUrl) {
                            await window.openPdfReaderFromSource(directPdfUrl, {
                                displayName: cleanName,
                                sourceLabel: 'server',
                                serverPath: filePath,
                                recentReference: filePath,
                                recentSource: 'file-manager'
                            });
                            this.recordRecentStorageDocument('server', filePath, 'pdf', 'file-manager');
                            return;
                        }
                    }
                    var result = await window.serverFiles.downloadFile(filePath, { responseType: 'blob' });
                    fileBlob = result.blob instanceof Blob ? result.blob : new Blob([result.blob || []], { type: 'application/pdf' });
                    backend = 'server';
                }
                var pdfFile = (typeof File === 'function')
                    ? new File([fileBlob], cleanName, { type: fileBlob.type || 'application/pdf' })
                    : fileBlob;
                if (typeof window.openPdfReaderFromFile === 'function') {
                    await window.openPdfReaderFromFile(pdfFile, cleanName);
                    if (filePath) {
                        this.recordRecentStorageDocument(backend, filePath, 'pdf', 'file-manager');
                    }
                } else {
                    var pdfUrl = URL.createObjectURL(fileBlob);
                    window.open(pdfUrl, '_blank');
                    if (filePath) {
                        this.recordRecentStorageDocument(backend, filePath, 'pdf', 'file-manager');
                    }
                }
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Download error: ' + err.message, '#f44336', 'white', 3000);
            }
        },

        openInNotepad: async function(entry, paneId) {
            var cleanName = this.getEntryDisplayName(entry);
            var paneState = this.getPaneState(paneId);
            var textContent;
            var isVfsSource = !!(entry && entry._vfsFullPath) || (paneState && paneState.mode === 'vfs');
            var recentBackend = '';
            var recentPath = '';

            if (entry._localFile) {
                // Local file - read as text
                textContent = await new Promise(function(resolve, reject) {
                    var reader = new FileReader();
                    reader.onload = function() { resolve(reader.result); };
                    reader.onerror = reject;
                    reader.readAsText(entry._localFile);
                });
            } else if (isVfsSource) {
                // VFS file (including encrypted vaults) - read via virtualFS
                var vfsPath = this.resolveVfsFilePath(entry, paneId);
                try {
                    var vfsResult = await window.virtualFS.read(vfsPath);
                    var data = vfsResult.data;
                    if (data instanceof ArrayBuffer) {
                        textContent = new TextDecoder('utf-8').decode(data);
                    } else if (data instanceof Uint8Array) {
                        textContent = new TextDecoder('utf-8').decode(data);
                    } else {
                        textContent = String(data);
                    }
                    recentBackend = 'vfs';
                    recentPath = vfsPath;
                } catch (err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Read error: ' + err.message, '#f44336', 'white', 3000);
                    return;
                }
            } else {
                // Server file - download and decode
                var filePath = this.resolveServerFilePath(entry, paneId);
                try {
                    var result = await window.serverFiles.downloadFile(filePath);
                    textContent = decodeURIComponent(escape(atob(result.content)));
                    recentBackend = 'server';
                    recentPath = filePath;
                } catch (err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Download error: ' + err.message, '#f44336', 'white', 3000);
                    return;
                }
            }

            if (recentBackend && recentPath) {
                this.recordRecentStorageDocument(recentBackend, recentPath, 'notepad', 'file-manager');
            }

            // Create new Notepad instance and load text
            if (typeof window.createNotepadInstance === 'function') {
                var info = await window.createNotepadInstance();
                if (info && info.panel && info.instanceId) {
                    if (typeof window.notepadApplyOpenedContent === 'function') {
                        var sourceInfo = null;
                        if (isVfsSource && vfsPath) {
                            sourceInfo = {
                                destination: 'home',
                                vfsPath: vfsPath,
                                canonicalPath: (typeof window.canonicalizeStorageBackendPath === 'function')
                                    ? (window.canonicalizeStorageBackendPath('vfs', vfsPath) || '')
                                    : ''
                            };
                        } else if (!isVfsSource && filePath) {
                            sourceInfo = {
                                destination: 'server',
                                serverPath: filePath,
                                canonicalPath: (typeof window.canonicalizeStorageBackendPath === 'function')
                                    ? (window.canonicalizeStorageBackendPath('server', filePath) || '')
                                    : ''
                            };
                        }
                        window.notepadApplyOpenedContent(info.panel, info.instanceId, textContent, cleanName, sourceInfo);
                    }
                }
            }
        },

        openAsCharacter: async function(entry, paneId) {
            var cleanName = this.getEntryDisplayName(entry);
            var paneState = this.getPaneState(paneId);
            var jsonText;
            var isVfsSource = !!(entry && entry._vfsFullPath) || (paneState && paneState.mode === 'vfs');
            var recentBackend = '';
            var recentPath = '';

            if (entry._localFile) {
                jsonText = await new Promise(function(resolve, reject) {
                    var reader = new FileReader();
                    reader.onload = function() { resolve(reader.result); };
                    reader.onerror = reject;
                    reader.readAsText(entry._localFile);
                });
            } else if (isVfsSource) {
                // VFS file (including encrypted vaults)
                var vfsPath = this.resolveVfsFilePath(entry, paneId);
                try {
                    var vfsResult = await window.virtualFS.read(vfsPath);
                    var data = vfsResult.data;
                    if (data instanceof ArrayBuffer) {
                        jsonText = new TextDecoder('utf-8').decode(data);
                    } else if (data instanceof Uint8Array) {
                        jsonText = new TextDecoder('utf-8').decode(data);
                    } else {
                        jsonText = String(data);
                    }
                    recentBackend = 'vfs';
                    recentPath = vfsPath;
                } catch (err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Read error: ' + err.message, '#f44336', 'white', 3000);
                    return;
                }
            } else {
                var filePath = this.resolveServerFilePath(entry, paneId);
                try {
                    var result = await window.serverFiles.downloadFile(filePath);
                    jsonText = decodeURIComponent(escape(atob(result.content)));
                    recentBackend = 'server';
                    recentPath = filePath;
                } catch (err) {
                    if (window.showExperienceNotification) window.showExperienceNotification('Download error: ' + err.message, '#f44336', 'white', 3000);
                    return;
                }
            }

            if (recentBackend && recentPath) {
                this.recordRecentStorageDocument(recentBackend, recentPath, 'character', 'file-manager');
            }

            try {
                if (typeof window.processServerLoadedData === 'function') {
                    var handled = await window.processServerLoadedData(jsonText, cleanName);
                    if (handled !== false) {
                        if (window.showExperienceNotification) window.showExperienceNotification('Character loaded: ' + cleanName, '#4CAF50', 'white', 3000);
                        return;
                    }
                }
                var data = JSON.parse(jsonText);
                if (typeof window.setAllFields === 'function') {
                    window.setAllFields(data);
                    if (window.showExperienceNotification) window.showExperienceNotification('Character loaded: ' + cleanName, '#4CAF50', 'white', 3000);
                }
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Invalid JSON: ' + err.message, '#f44336', 'white', 3000);
            }
        },

        // ========================
        // OPEN IN HOSTED APP
        // ========================

        findRunningHostedAppPanel: function(appId) {
            var wanted = String(appId || '').trim();
            if (!wanted) return null;
            var panels = document.querySelectorAll('.app-host-panel[data-app-id]');
            for (var i = panels.length - 1; i >= 0; i--) {
                var panel = panels[i];
                if (String(panel.getAttribute('data-app-id') || '') !== wanted) continue;
                return panel;
            }
            return null;
        },

        canonicalStoragePathForOpen: function(backend, backendPath) {
            if (typeof window.normalizeStorageShortcutCanonicalPath !== 'function') return '';
            return window.normalizeStorageShortcutCanonicalPath('', {
                backend: backend,
                backendPath: backendPath
            });
        },

        sendOpenFileToHostedApp: function(iframe, payload, delayMs) {
            if (!iframe) return;
            var send = function() {
                try {
                    iframe.contentWindow.postMessage(Object.assign({ type: 'coc-host-openFile' }, payload), '*');
                } catch(e) { /* cross-origin */ }
            };
            if (delayMs > 0) setTimeout(send, delayMs);
            else send();
        },

        openInHostedApp: async function(entry, paneId, app) {
            var cleanName = this.getEntryDisplayName(entry);
            var paneState = this.getPaneState(paneId);
            var content = '';
            var source = 'device';
            var displayPath = cleanName;
            var canonicalPath = '';
            var encoding = '';
            var pathOnlyOpen = app && String(app.id || '') === 'vellum-editor';

            try {
                if (entry._localFile) {
                    source = 'device';
                    encoding = 'base64';
                    content = await new Promise(function(resolve, reject) {
                        var reader = new FileReader();
                        reader.onload = function() {
                            var r = reader.result || '';
                            resolve(r.indexOf(',') !== -1 ? r.split(',')[1] : r);
                        };
                        reader.onerror = reject;
                        reader.readAsDataURL(entry._localFile);
                    });
                } else if ((entry._vfsFullPath || paneMode === 'vfs') && window.virtualFS) {
                    var vfsPath = this.resolveVfsFilePath(entry, paneId);
                    source = 'vfs';
                    canonicalPath = this.canonicalStoragePathForOpen('vfs', vfsPath);
                    displayPath = canonicalPath || vfsPath;
                    if (!pathOnlyOpen || !canonicalPath) {
                        var vfsResult = await window.virtualFS.read(vfsPath);
                        content = vfsResult && vfsResult.data != null ? String(vfsResult.data) : '';
                    }
                } else if (entry._serverFullPath || paneMode === 'server') {
                    var filePath = this.resolveServerFilePath(entry, paneId);
                    source = 'server';
                    canonicalPath = this.canonicalStoragePathForOpen('server', filePath);
                    displayPath = canonicalPath || filePath;
                    if (!pathOnlyOpen || !canonicalPath) {
                        var result = await window.serverFiles.downloadFile(filePath);
                        content = result.content || '';
                    }
                }
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Download error: ' + err.message, '#f44336', 'white', 3000);
                return;
            }

            var panel = this.findRunningHostedAppPanel(app && app.id);
            var created = false;
            if (!panel) {
                if (typeof window.createAppHostInstance !== 'function') return;
                var instance = window.createAppHostInstance(app);
                if (!instance || !instance.panel) return;
                panel = instance.panel;
                created = true;
            } else {
                panel.style.display = 'flex';
                panel.classList.add('open');
                if (typeof window.bringToFront === 'function') window.bringToFront(panel);
            }

            var iframe = panel.querySelector('.app-host-frame');
            if (!iframe) return;

            // Determine MIME type
            var ext = cleanName.indexOf('.') !== -1 ? cleanName.split('.').pop().toLowerCase() : '';
            var mimeMap = {
                jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
                webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
                txt: 'text/plain', md: 'text/markdown', css: 'text/css', js: 'text/javascript',
                html: 'text/html', json: 'application/json', pdf: 'application/pdf',
                mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
                mp4: 'video/mp4', webm: 'video/webm', csv: 'text/csv', xml: 'text/xml'
            };
            var mimeType = mimeMap[ext] || 'application/octet-stream';

            this.sendOpenFileToHostedApp(iframe, {
                source: source,
                path: canonicalPath || displayPath,
                canonicalPath: canonicalPath || '',
                displayPath: displayPath,
                name: cleanName,
                content: content,
                encoding: encoding,
                mimeType: mimeType
            }, created ? 1500 : 0);
        },

        // ========================
        // BROTLI COMPRESS / DECOMPRESS
        // ========================

        // Download a server file and return raw bytes
        _downloadRaw: async function(paneState, fileName) {
            var filePath = paneState.path ? paneState.path + '/' + fileName : fileName;
            var result = await window.serverFiles.downloadFile(filePath, { responseType: 'arrayBuffer' });
            return new Uint8Array(result.data);
        },

        // Upload raw bytes to server
        _uploadRaw: async function(paneState, fileName, bytes) {
            var dirPath = paneState.path || '';
            if (window.VellumContentSecurity) {
                var relativeFilePath = window.VellumContentSecurity.requireRelativePath(fileName);
                var separatorIndex = relativeFilePath.lastIndexOf('/');
                if (separatorIndex >= 0) {
                    var nestedDir = relativeFilePath.slice(0, separatorIndex);
                    fileName = relativeFilePath.slice(separatorIndex + 1);
                    dirPath = dirPath ? dirPath.replace(/\/+$/, '') + '/' + nestedDir : nestedDir;
                } else {
                    fileName = relativeFilePath;
                }
            }
            var base64 = window.brotliTar.uint8ArrayToBase64(bytes);
            await this.uploadServerFile(fileName, base64, dirPath);
        },

        // Compress selected file(s) individually to .br
        doCompressBr: async function(paneId) {
            if (!window.brotliTar) { if (window.showExperienceNotification) window.showExperienceNotification('Brotli library not loaded', '#f44336', 'white', 3000); return; }
            var self = this;
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'server') return;
            var entries = this.getSelectedEntries(paneId).filter(function(e) { return !e.isDir; });
            if (entries.length === 0) return;

            this.showProgress('Compressing...', 0, entries.length);
            try {
                for (var i = 0; i < entries.length; i++) {
                    var name = entries[i].name.replace(/\/$/g, '');
                    this.updateProgress(i, entries.length);
                    var raw = await this._downloadRaw(paneState, name);
                    var compressed = await window.brotliTar.compress(raw);
                    await this._uploadRaw(paneState, name + '.br', compressed);
                }
                if (window.showExperienceNotification) window.showExperienceNotification('Compressed ' + entries.length + ' file(s)', '#4CAF50', 'white', 2000);
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Compress error: ' + err.message, '#f44336', 'white', 3000);
            }
            this.hideProgress();
            this.refreshPane(paneId);
        },

        // Decompress a .br file
        doDecompressBr: async function(entry, paneId) {
            if (!window.brotliTar) { if (window.showExperienceNotification) window.showExperienceNotification('Brotli library not loaded', '#f44336', 'white', 3000); return; }
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'server') return;
            var name = entry.name.replace(/\/$/g, '');

            this.showProgress('Decompressing...', 0, 1);
            try {
                var raw = await this._downloadRaw(paneState, name);
                var decompressed = await window.brotliTar.decompress(raw);
                var outName = name.replace(/\.br$/i, '');
                if (outName === name) outName = name + '.decompressed';
                await this._uploadRaw(paneState, outName, decompressed);
                if (window.showExperienceNotification) window.showExperienceNotification('Decompressed: ' + outName, '#4CAF50', 'white', 2000);
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Decompress error: ' + err.message, '#f44336', 'white', 3000);
            }
            this.hideProgress();
            this.refreshPane(paneId);
        },

        // Archive selected files into a .tar.br
        doArchiveTarBr: async function(paneId) {
            if (!window.brotliTar) { if (window.showExperienceNotification) window.showExperienceNotification('Brotli library not loaded', '#f44336', 'white', 3000); return; }
            var self = this;
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'server') return;
            var entries = this.getSelectedEntries(paneId).filter(function(e) { return !e.isDir; });
            if (entries.length === 0) return;

            // Prompt for archive name
            var defaultName = 'archive';
            if (paneState.path) {
                var parts = paneState.path.split('/');
                defaultName = parts[parts.length - 1] || 'archive';
            }
            this.showInlineInput(paneId, 'Archive name:', defaultName + '.tar.br', function(archiveName) {
                if (!archiveName) return;
                if (!archiveName.endsWith('.tar.br')) archiveName += '.tar.br';
                self._doArchiveTarBrExecute(paneId, entries, archiveName);
            });
        },

        _doArchiveTarBrExecute: async function(paneId, entries, archiveName) {
            var paneState = this.getPaneState(paneId);
            this.showProgress('Archiving...', 0, entries.length + 1);
            try {
                var files = [];
                for (var i = 0; i < entries.length; i++) {
                    var name = entries[i].name.replace(/\/$/g, '');
                    this.updateProgress(i, entries.length + 1);
                    var raw = await this._downloadRaw(paneState, name);
                    files.push({ name: name, data: raw });
                }
                this.updateProgress(entries.length, entries.length + 1);
                var compressed = await window.brotliTar.compressTarBr(files);
                await this._uploadRaw(paneState, archiveName, compressed);
                if (window.showExperienceNotification) window.showExperienceNotification('Archive created: ' + archiveName + ' (' + files.length + ' files)', '#4CAF50', 'white', 2000);
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Archive error: ' + err.message, '#f44336', 'white', 3000);
            }
            this.hideProgress();
            this.refreshPane(paneId);
        },

        // Extract a .tar.br archive
        doExtractTarBr: async function(entry, paneId) {
            if (!window.brotliTar) { if (window.showExperienceNotification) window.showExperienceNotification('Brotli library not loaded', '#f44336', 'white', 3000); return; }
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'server') return;
            var name = entry.name.replace(/\/$/g, '');

            this.showProgress('Extracting...', 0, 1);
            try {
                var raw = await this._downloadRaw(paneState, name);
                var files = await window.brotliTar.decompressTarBr(raw);
                if (window.VellumContentSecurity) {
                    files = window.VellumContentSecurity.validateArchiveEntries(files);
                }
                for (var i = 0; i < files.length; i++) {
                    this.updateProgress(i, files.length);
                    await this._uploadRaw(paneState, files[i].name, files[i].data);
                }
                if (window.showExperienceNotification) window.showExperienceNotification('Extracted ' + files.length + ' file(s) from ' + name, '#4CAF50', 'white', 2000);
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Extract error: ' + err.message, '#f44336', 'white', 3000);
            }
            this.hideProgress();
            this.refreshPane(paneId);
        },

        // ========================
        // ZIP COMPRESS / EXTRACT
        // ========================

        doCompressZip: async function(entry, paneId) {
            if (typeof JSZip === 'undefined') { if (window.showExperienceNotification) window.showExperienceNotification('JSZip library not loaded', '#f44336', 'white', 3000); return; }
            var self = this;
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'server') return;
            var folderName = entry.name.replace(/\/$/g, '');
            var folderPath = paneState.path ? paneState.path + '/' + folderName : folderName;

            this.showProgress('Scanning folder...', 0, 1);
            try {
                // Recursively list all files in the folder
                var allFiles = await this._listServerDirRecursive(folderPath);

                if (allFiles.length === 0) {
                    this.hideProgress();
                    if (window.showExperienceNotification) window.showExperienceNotification('Folder is empty', '#f44336', 'white', 2000);
                    return;
                }

                var zip = new JSZip();
                this.showProgress('Compressing...', 0, allFiles.length);

                for (var i = 0; i < allFiles.length; i++) {
                    this.updateProgress(i, allFiles.length);
                    // Relative path within the folder
                    var relativePath = allFiles[i].path.substring(folderPath.length + 1);
                    var fileBytes = await this._downloadRaw({ path: '' }, allFiles[i].path);
                    zip.file(relativePath, fileBytes);
                }

                this.showProgress('Generating .zip...', allFiles.length, allFiles.length + 1);
                var blob = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
                var zipFileName = folderName + '.zip';
                await this._uploadRaw(paneState, zipFileName, blob);
                if (window.showExperienceNotification) window.showExperienceNotification('Created: ' + zipFileName + ' (' + allFiles.length + ' files)', '#4CAF50', 'white', 2000);
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('ZIP error: ' + err.message, '#f44336', 'white', 3000);
            }
            this.hideProgress();
            this.refreshPane(paneId);
        },

        // Recursively collect all files from a server directory
        _listServerDirRecursive: async function(dirPath) {
            var raw = await this.listServerDir(dirPath, false);
            var entries = this.cleanEntries(raw);
            var allFiles = [];
            for (var i = 0; i < entries.length; i++) {
                var e = entries[i];
                var eName = e.name.replace(/\/$/g, '');
                var fullPath = dirPath + '/' + eName;
                if (e.isDir) {
                    var subFiles = await this._listServerDirRecursive(fullPath);
                    allFiles = allFiles.concat(subFiles);
                } else {
                    allFiles.push({ path: fullPath, name: eName });
                }
            }
            return allFiles;
        },

        doCompressZipSelection: async function(paneId) {
            if (typeof JSZip === 'undefined') { if (window.showExperienceNotification) window.showExperienceNotification('JSZip library not loaded', '#f44336', 'white', 3000); return; }
            var self = this;
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'server') return;
            var selected = this.getSelectedEntries(paneId);
            if (selected.length === 0) return;

            // Prompt for zip name
            var defaultName = selected.length === 1 ? selected[0].name.replace(/\/$/g, '') : 'archive';
            this.showInlineInput(paneId, 'ZIP file name:', defaultName + '.zip', function(zipName) {
                if (!zipName) return;
                if (!zipName.toLowerCase().endsWith('.zip')) zipName += '.zip';
                self._doCompressZipSelectionExecute(paneId, selected, zipName);
            });
        },

        _doCompressZipSelectionExecute: async function(paneId, selected, zipName) {
            var paneState = this.getPaneState(paneId);
            var zip = new JSZip();
            var fileCount = 0;

            this.showProgress('Scanning...', 0, selected.length);
            try {
                for (var i = 0; i < selected.length; i++) {
                    var e = selected[i];
                    var eName = e.name.replace(/\/$/g, '');
                    this.updateProgress(i, selected.length);

                    if (e.isDir) {
                        // Recursively add directory contents
                        var dirPath = paneState.path ? paneState.path + '/' + eName : eName;
                        var dirFiles = await this._listServerDirRecursive(dirPath);
                        for (var j = 0; j < dirFiles.length; j++) {
                            var relativePath = eName + '/' + dirFiles[j].path.substring(dirPath.length + 1);
                            var bytes = await this._downloadRaw({ path: '' }, dirFiles[j].path);
                            zip.file(relativePath, bytes);
                            fileCount++;
                        }
                    } else {
                        var fileBytes = await this._downloadRaw(paneState, eName);
                        zip.file(eName, fileBytes);
                        fileCount++;
                    }
                }

                if (fileCount === 0) {
                    this.hideProgress();
                    if (window.showExperienceNotification) window.showExperienceNotification('Nothing to compress', '#f44336', 'white', 2000);
                    return;
                }

                this.showProgress('Generating .zip...', selected.length, selected.length + 1);
                var blob = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
                await this._uploadRaw(paneState, zipName, blob);
                if (window.showExperienceNotification) window.showExperienceNotification('Created: ' + zipName + ' (' + fileCount + ' files)', '#4CAF50', 'white', 2000);
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('ZIP error: ' + err.message, '#f44336', 'white', 3000);
            }
            this.hideProgress();
            this.refreshPane(paneId);
        },

        doExtractZip: async function(entry, paneId) {
            if (typeof JSZip === 'undefined') { if (window.showExperienceNotification) window.showExperienceNotification('JSZip library not loaded', '#f44336', 'white', 3000); return; }
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'server') return;
            var name = entry.name.replace(/\/$/g, '');

            this.showProgress('Downloading .zip...', 0, 1);
            try {
                var raw = await this._downloadRaw(paneState, name);
                var zip = new JSZip();
                await zip.loadAsync(raw);

                var archiveEntries = [];
                zip.forEach(function(relativePath, file) {
                    if (!file.dir) {
                        archiveEntries.push({
                            name: file.unsafeOriginalName || relativePath,
                            size: Number(file._data && file._data.uncompressedSize || 0),
                            zipPath: relativePath,
                            file: file
                        });
                    }
                });
                if (window.VellumContentSecurity) {
                    archiveEntries = window.VellumContentSecurity.validateArchiveEntries(archiveEntries);
                }
                var fileNames = archiveEntries.map(function (archiveEntry) {
                    return archiveEntry.name;
                });

                if (fileNames.length === 0) {
                    this.hideProgress();
                    if (window.showExperienceNotification) window.showExperienceNotification('ZIP is empty', '#f44336', 'white', 2000);
                    return;
                }

                // Extract folder name from zip filename
                var extractFolder = name.replace(/\.zip$/i, '');
                if (window.VellumContentSecurity) {
                    extractFolder = window.VellumContentSecurity.requireRelativePath(extractFolder, {
                        maxDepth: 1
                    });
                }
                var extractPath = paneState.path ? paneState.path + '/' + extractFolder : extractFolder;

                this.showProgress('Extracting...', 0, fileNames.length);
                var extractedBytes = 0;
                for (var i = 0; i < fileNames.length; i++) {
                    this.updateProgress(i, fileNames.length);
                    var content = await archiveEntries[i].file.async('uint8array');
                    if (content.byteLength > 256 * 1024 * 1024) {
                        throw new Error('ZIP entry exceeds the extraction size limit: ' + fileNames[i]);
                    }
                    extractedBytes += content.byteLength;
                    if (extractedBytes > 1024 * 1024 * 1024) {
                        throw new Error('ZIP archive exceeds the total extraction size limit.');
                    }
                    await this._uploadRaw({ path: extractPath }, archiveEntries[i].name, content);
                }
                if (window.showExperienceNotification) window.showExperienceNotification('Extracted ' + fileNames.length + ' file(s) to ' + extractFolder + '/', '#4CAF50', 'white', 2000);
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Extract error: ' + err.message, '#f44336', 'white', 3000);
            }
            this.hideProgress();
            this.refreshPane(paneId);
        },

        doInstallCapp: async function(entry, paneId) {
            if (!window.brotliTar) { if (window.showExperienceNotification) window.showExperienceNotification('Brotli library not loaded', '#f44336', 'white', 3000); return; }
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'server') return;
            var name = entry.name.replace(/\/$/g, '');

            this.showProgress('Installing app...', 0, 1);
            try {
                var raw = await this._downloadRaw(paneState, name);
                var files = await window.brotliTar.decompressTarBr(raw);
                if (window.VellumContentSecurity) {
                    files = window.VellumContentSecurity.validateArchiveEntries(files);
                }

                // Find manifest.json in the package
                var manifestFile = null;
                for (var i = 0; i < files.length; i++) {
                    var fn = files[i].name.replace(/^\.?\//, '');
                    if (fn === 'manifest.json' || fn.endsWith('/manifest.json')) {
                        manifestFile = files[i];
                        break;
                    }
                }
                if (!manifestFile) throw new Error('No manifest.json found in package');

                var manifestText = typeof manifestFile.data === 'string' ? manifestFile.data : new TextDecoder().decode(manifestFile.data);
                var manifest = JSON.parse(manifestText);
                if (window.VellumContentSecurity) {
                    window.VellumContentSecurity.assertSafeObjectGraph(manifest);
                }
                if (!manifest.name) throw new Error('Invalid manifest: missing name');

                // Determine app folder from manifest or package name
                var appFolder = 'apps/' + (manifest.name.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase());

                // Upload all files to server under appFolder
                for (var j = 0; j < files.length; j++) {
                    this.updateProgress(j, files.length);
                    var filePath = files[j].name.replace(/^\.?\//, '');
                    await this._uploadRaw(paneState, appFolder + '/' + filePath, files[j].data);
                }

                // Set the URL relative to the app folder
                if (manifest.url) {
                    var packageEntryPoint = window.VellumContentSecurity
                        ? window.VellumContentSecurity.requireRelativePath(manifest.url.replace(/^\.?\//, ''))
                        : manifest.url.replace(/^\.?\//, '');
                    manifest.url = appFolder + '/' + packageEntryPoint;
                } else {
                    manifest.url = appFolder + '/index.html';
                }
                manifest.manifestUrl = appFolder + '/manifest.json';
                manifest.source = 'capp';

                // Install the app
                if (typeof window.installApp === 'function') {
                    window.installApp(manifest);
                    if (window.showExperienceNotification) window.showExperienceNotification('Installed "' + manifest.name + '" from package', '#4CAF50', 'white', 2000);
                } else {
                    throw new Error('App install function not available');
                }
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Install error: ' + err.message, '#f44336', 'white', 3000);
            }
            this.hideProgress();
            this.refreshPane(paneId);
        },

        // ========================
        // KEYBOARD
        // ========================
        handleKeyDown: function(e) {
            if (!this.panel || this.panel.style.display === 'none') return;
            // Close context menu on any key
            this.closeContextMenu();
            // Don't handle if we're not at front
            if (typeof window.isPanelAtFront === 'function' && !window.isPanelAtFront(this.panel)) return;
            // Don't steal from inputs outside our panel
            if ((e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') && !e.target.closest('#fileManagerPanel')) return;
            // Allow typing in our inline inputs
            if (e.target.closest('.fm-inline-input') || e.target.closest('.fm-inline-confirm') || e.target.closest('.fm-path-input')) return;

            var paneId = this.state.activePane;
            var handled = true;

            switch (e.key) {
                case 'ArrowUp': this.moveCursor(paneId, -1); break;
                case 'ArrowDown': this.moveCursor(paneId, 1); break;
                case 'Home': this.setCursor(paneId, 0); break;
                case 'End':
                    var entries = this.getPaneState(paneId).mode === 'server' ? this.getPaneState(paneId).entries : this.getPaneState(paneId).localFiles;
                    this.setCursor(paneId, entries.length - 1);
                    break;
                case 'Enter':
                    var ps = this.getPaneState(paneId);
                    if (ps.mode === 'server' && ps.entries.length > 0) {
                        var ent = ps.entries[ps.cursorIndex];
                        if (ent && ent.isDir) this.enterDirectory(paneId, ent.name);
                        else if (ent) this.doView();
                    }
                    break;
                case 'Backspace': this.goUp(paneId); break;
                case 'Tab':
                    this.state.activePane = paneId === 'left' ? 'right' : 'left';
                    this.updateActivePaneHighlight();
                    break;
                case 'Insert': this.toggleSelection(paneId); this.moveCursor(paneId, 1); break;
                case 'F3': this.doView(); break;
                case 'F5': this.doCopy(); break;
                case 'F6': this.doMoveRename(); break;
                case 'F7': this.doMkdir(); break;
                case 'F8': this.doDelete(); break;
                case 'Delete': this.doDelete(); break;
                default:
                    if (e.ctrlKey && (e.key === 'a' || e.key === 'A')) {
                        this.selectAll(paneId);
                    } else if (e.ctrlKey && (e.key === 'r' || e.key === 'R')) {
                        this.refreshBothPanes();
                    } else if (e.ctrlKey && (e.key === 'f' || e.key === 'F')) {
                        this.showVfsSearch(paneId);
                    } else {
                        handled = false;
                    }
            }

            if (handled) { e.preventDefault(); e.stopPropagation(); }
        },

        // ========================
        // PANE MODE & SWAP
        // ========================
        setMode: function(paneId, mode) {
            var paneState = this.getPaneState(paneId);
            if (mode !== 'server' && mode !== 'vfs' && mode !== 'local') {
                mode = 'vfs';
            }
            var previousMode = paneState.mode;
            var previousPath = paneState.path;
            paneState.mode = mode;
            paneState.cursorIndex = 0;
            paneState.selectedSet.clear();

            if (mode === 'server') {
                if (previousMode === 'vfs') {
                    var explicitRemotePath = '';
                    try {
                        if (window.userManager && typeof window.userManager.resolveHomeRemoteStoragePath === 'function') {
                            explicitRemotePath = String(window.userManager.resolveHomeRemoteStoragePath(previousPath) || '').trim();
                        }
                    } catch (_resolveRemoteErr) {
                        explicitRemotePath = '';
                    }
                    paneState.path = explicitRemotePath || this.getHomeRelativePath(previousPath);
                } else if (previousMode !== 'server') {
                    paneState.path = '';
                }
                this.navigateTo(paneId, paneState.path || '');
            } else if (mode === 'vfs') {
                var vfsPath = paneState.path;
                if (previousMode === 'server') {
                    if (this.isRemotePublicHtmlPath(previousPath)) {
                        vfsPath = this.getHomeRootPath();
                    } else {
                        var resolvedHomePath = '';
                        try {
                            if (window.userManager && typeof window.userManager.resolveHomeVfsPathFromRemote === 'function') {
                                resolvedHomePath = String(window.userManager.resolveHomeVfsPathFromRemote(previousPath) || '').trim();
                            }
                        } catch (_resolveVfsErr) {
                            resolvedHomePath = '';
                        }
                        if (resolvedHomePath) {
                            vfsPath = resolvedHomePath;
                        } else {
                            var relative = this.normalizePanePath(previousPath);
                            var homeRoot = this.getHomeRootPath();
                            vfsPath = relative ? (homeRoot ? homeRoot + '/' + relative : relative) : homeRoot;
                        }
                    }
                } else if (previousMode !== 'vfs') {
                    vfsPath = this.getHomeRootPath();
                }
                if (!vfsPath || !this._isPathAllowed(vfsPath)) {
                    vfsPath = this.getHomeRootPath();
                }
                paneState.path = vfsPath || '';
                this.navigateVfs(paneId, vfsPath || '');
            } else {
                paneState.path = '';
                this.renderLocalEntries(paneId);
            }
            this.savePreferences();
        },

        setActivePane: function(paneId) {
            this.state.activePane = paneId;
            this.updateActivePaneHighlight();
        },

        swapPanes: function() {
            var tmp = this.state.left;
            this.state.left = this.state.right;
            this.state.right = tmp;
            // Update mode selects
            var leftSel = this.panel.querySelector('.fm-pane-mode[data-pane="left"]');
            var rightSel = this.panel.querySelector('.fm-pane-mode[data-pane="right"]');
            if (leftSel) leftSel.value = this.state.left.mode;
            if (rightSel) rightSel.value = this.state.right.mode;
            this.renderPane('left');
            this.renderPane('right');
            this.updatePathDisplay('left');
            this.updatePathDisplay('right');
        },

        // ========================
        // UTILITY
        // ========================
        dispatchTrashStateChanged: function() {
            try {
                window.dispatchEvent(new CustomEvent('trashStateChanged'));
            } catch (e) { /* ignore */ }
        },

        textToBase64: function(text) {
            try {
                return btoa(unescape(encodeURIComponent(text)));
            } catch (e) {
                return btoa(text);
            }
        },

        base64ToText: function(base64) {
            try {
                return decodeURIComponent(escape(atob(base64)));
            } catch (e) {
                return atob(base64);
            }
        },

        isTrashMetaName: function(name) {
            if (!name) return false;
            return name.charAt(0) === '.' && name.slice(-this.trashMetaSuffix.length) === this.trashMetaSuffix;
        },

        isTrashPath: function(path) {
            var normalized = this.normalizeServerPath(path);
            if (!normalized) return false;
            return normalized === this.trashDirName || normalized.indexOf(this.trashDirName + '/') === 0;
        },

        getTrashMetaFilename: function(trashName) {
            return '.' + trashName + this.trashMetaSuffix;
        },

        getTrashMetaPath: function(trashFullPath) {
            var normalized = this.normalizeServerPath(trashFullPath);
            if (!this.isTrashPath(normalized)) return '';
            var trashName = normalized.split('/').pop() || '';
            if (!trashName || this.isTrashMetaName(trashName)) return '';
            return this.trashDirName + '/' + this.getTrashMetaFilename(trashName);
        },

        createTrashFileName: function(originalName) {
            var clean = (originalName || 'file').replace(/[\\\/]/g, '_');
            var stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
            var randomPart = Math.random().toString(36).slice(2, 8);
            return clean + '__' + stamp + '_' + randomPart;
        },

        ensureTrashDir: async function() {
            try {
                await window.serverFiles.mkdir(this.trashDirName);
            } catch (err) {
                if (!err || err.message !== 'ALREADY_EXISTS') throw err;
            }
        },

        ensureServerDirectoryPath: async function(dirPath) {
            var normalized = this.normalizeServerPath(dirPath);
            if (!normalized) return;

            var parts = normalized.split('/').filter(Boolean);
            var current = '';
            for (var i = 0; i < parts.length; i++) {
                current = current ? current + '/' + parts[i] : parts[i];
                try {
                    await window.serverFiles.mkdir(current);
                } catch (err) {
                    if (!err || err.message !== 'ALREADY_EXISTS') throw err;
                }
            }
        },

        listServerDirectoryEntries: async function(dirPath) {
            var raw = await this.listServerDir(dirPath, true);
            return raw.map(function(e) {
                var name = e && e.name ? String(e.name) : '';
                while (name.indexOf('./') === 0) name = name.slice(2);
                var isDir = name.endsWith('/');
                var cleanName = name.replace(/\/$/g, '');
                return { name: cleanName, isDir: isDir };
            }).filter(function(e) {
                return e.name && e.name !== '.' && e.name !== '..';
            });
        },

        deleteServerDirectoryRecursive: async function(dirPath) {
            var normalized = this.normalizeServerPath(dirPath);
            if (!normalized) return;

            var children = await this.listServerDirectoryEntries(normalized);
            for (var i = 0; i < children.length; i++) {
                var child = children[i];
                var childPath = normalized + '/' + child.name;
                if (child.isDir) {
                    await this.deleteServerDirectoryRecursive(childPath);
                } else {
                    await window.serverFiles.deleteFile(childPath);
                }
            }

            await window.serverFiles.removeDir(normalized);
        },

        deleteVfsDirectoryRecursive: async function(dirPath) {
            var normalized = this.normalizePanePath(dirPath);
            if (!normalized) return;

            var children = await window.virtualFS.list(normalized);
            for (var i = 0; i < children.length; i++) {
                var child = children[i];
                var childPath = this.normalizePanePath(child.path || (normalized + '/' + child.name.replace(/\/$/g, '')));
                if (child.isDir) {
                    await this.deleteVfsDirectoryRecursive(childPath);
                } else {
                    await window.virtualFS.deletePermanently(childPath);
                }
            }

            await window.virtualFS.deletePermanently(normalized);
        },

        deletePathPermanently: async function(mode, fullPath, isDir) {
            if (mode === 'vfs') {
                var normalizedVfs = this.normalizePanePath(fullPath);
                if (!normalizedVfs) throw new Error('Invalid path');
                if (isDir) {
                    await this.deleteVfsDirectoryRecursive(normalizedVfs);
                } else {
                    await window.virtualFS.deletePermanently(normalizedVfs);
                }
                return;
            }

            var normalizedServer = this.normalizeServerPath(fullPath);
            if (!normalizedServer) throw new Error('Invalid path');
            if (isDir) {
                await this.deleteServerDirectoryRecursive(normalizedServer);
            } else {
                await window.serverFiles.deleteFile(normalizedServer);
            }
        },

        moveFileToTrash: async function(fullPath, isDir) {
            var normalized = this.normalizeServerPath(fullPath);
            if (!normalized) throw new Error('Invalid path');
            if (this.isTrashPath(normalized)) throw new Error('Item is already in Trash');

            await this.ensureTrashDir();

            var cleanName = normalized.split('/').pop() || 'file';
            var trashName = this.createTrashFileName(cleanName);
            var trashPath = this.trashDirName + '/' + trashName;
            var metaFilename = this.getTrashMetaFilename(trashName);
            var metaPath = this.trashDirName + '/' + metaFilename;

            await window.serverFiles.moveFile(normalized, trashPath);

            var metadata = {
                originalPath: normalized,
                isDir: !!isDir,
                deletedAt: new Date().toISOString(),
                deletedBy: (typeof window.getPlayerName === 'function' ? (window.getPlayerName() || '') : '')
            };

            try {
                await this.uploadServerFile(metaFilename, this.textToBase64(JSON.stringify(metadata)), this.trashDirName);
            } catch (err) {
                try { await window.serverFiles.moveFile(trashPath, normalized); } catch (rollbackErr) { /* ignore */ }
                throw err;
            }

            if (typeof window.removeRecentServerDocument === 'function') {
                window.removeRecentServerDocument(normalized);
            }
            this.dispatchTrashStateChanged();
            return { trashPath: trashPath, metaPath: metaPath };
        },

        deleteTrashFilePermanently: async function(fullPath, isDir) {
            var normalized = this.normalizeServerPath(fullPath);
            if (!normalized) throw new Error('Invalid path');

            if (isDir) {
                await this.deleteServerDirectoryRecursive(normalized);
            } else {
                await window.serverFiles.deleteFile(normalized);
            }

            var metaPath = this.getTrashMetaPath(normalized);
            if (metaPath) {
                try { await window.serverFiles.deleteFile(metaPath); } catch (err) { /* ignore */ }
            }
            this.dispatchTrashStateChanged();
        },

        restoreFromTrash: async function(trashFullPath) {
            var normalized = this.normalizeServerPath(trashFullPath);
            if (!normalized || !this.isTrashPath(normalized)) throw new Error('Not a trash file');

            var trashName = normalized.split('/').pop() || '';
            if (!trashName || this.isTrashMetaName(trashName)) throw new Error('Invalid trash item');

            var metaPath = this.getTrashMetaPath(normalized);
            if (!metaPath) throw new Error('Missing trash metadata');

            var metadata = null;
            try {
                var metaFile = await window.serverFiles.downloadFile(metaPath);
                metadata = JSON.parse(this.base64ToText(metaFile.content));
            } catch (err) {
                // No metadata — extract original name from trash filename
                // Trash format: originalName__timestamp_random
                var dblUnder = trashName.indexOf('__');
                var originalName = dblUnder > 0 ? trashName.substring(0, dblUnder) : trashName;
                metadata = { originalPath: originalName, isDir: false };
            }

            var originalPath = this.normalizeServerPath(metadata.originalPath || '');
            if (!originalPath) throw new Error('Invalid restore location');

            var slashIdx = originalPath.lastIndexOf('/');
            var parentDir = slashIdx > -1 ? originalPath.substring(0, slashIdx) : '';
            if (parentDir) await this.ensureServerDirectoryPath(parentDir);

            try {
                await window.serverFiles.moveFile(normalized, originalPath);
            } catch (err3) {
                if (err3 && err3.message === 'ALREADY_EXISTS') {
                    var overwrite = confirm('A file named "' + (originalPath.split('/').pop() || originalPath) + '" already exists. Overwrite?');
                    if (!overwrite) return '';
                    if (metadata.isDir) {
                        await this.deleteServerDirectoryRecursive(originalPath);
                    } else {
                        try {
                            await window.serverFiles.deleteFile(originalPath);
                        } catch (removeErr) {
                            await this.deleteServerDirectoryRecursive(originalPath);
                        }
                    }
                    await window.serverFiles.moveFile(normalized, originalPath);
                } else {
                    throw err3;
                }
            }

            try { await window.serverFiles.deleteFile(metaPath); } catch (err4) { /* ignore */ }
            this.dispatchTrashStateChanged();
            return originalPath;
        },

        emptyTrash: async function() {
            var removedCount = 0;

            // Empty server trash
            await this.ensureTrashDir();
            var entries = [];
            try {
                entries = await this.listServerDirectoryEntries(this.trashDirName);
            } catch (err) {
                if (err && err.message !== 'DIR_NOT_FOUND') throw err;
            }
            for (var i = 0; i < entries.length; i++) {
                var item = entries[i];
                var full = this.trashDirName + '/' + item.name;
                try {
                    if (item.isDir) {
                        await this.deleteServerDirectoryRecursive(full);
                        removedCount += 1;
                    } else {
                        await window.serverFiles.deleteFile(full);
                        if (!this.isTrashMetaName(item.name)) removedCount += 1;
                    }
                } catch (err2) { /* ignore and continue */ }
            }

            // Empty VFS trash too
            try {
                if (window.virtualFS && typeof window.virtualFS.emptyTrash === 'function') {
                    var vfsCount = await window.virtualFS.emptyTrash();
                    removedCount += (vfsCount || 0);
                }
            } catch (e) { /* ignore */ }

            this.dispatchTrashStateChanged();
            return removedCount;
        },

        getTrashStats: async function() {
            var serverCount = 0;
            try {
                var entries = await this.listServerDir(this.trashDirName, true);
                var self = this;
                entries.forEach(function(e) {
                    var name = (e && e.name ? e.name : '').replace(/\/$/g, '');
                    if (!name || name === '.' || name === '..') return;
                    if (self.isTrashMetaName(name)) return;
                    serverCount += 1;
                });
            } catch (err) {
                if (err && err.message !== 'DIR_NOT_FOUND') throw err;
            }

            // Also count VFS trash items
            var vfsCount = 0;
            try {
                if (window.virtualFS && typeof window.virtualFS.getTrashStats === 'function') {
                    var vfsStats = await window.virtualFS.getTrashStats();
                    vfsCount = vfsStats.count || 0;
                }
            } catch (e) { /* ignore */ }

            var total = serverCount + vfsCount;
            return { count: total, hasItems: total > 0, serverCount: serverCount, vfsCount: vfsCount };
        },

        openTrashFolder: async function() {
            this.open();

            var paneId = this.state.activePane || 'left';
            var paneState = this.getPaneState(paneId);

            // Check where the trash items are
            var serverCount = 0;
            var vfsCount = 0;
            try {
                var stats = await this.getTrashStats();
                serverCount = stats.serverCount || 0;
                vfsCount = stats.vfsCount || 0;
            } catch (e) { /* ignore */ }

            if (vfsCount > 0 && serverCount === 0) {
                // Only VFS trash — open VFS trash pane
                if (paneState.mode !== 'vfs') {
                    paneState.mode = 'vfs';
                    var modeSel2 = this.panel.querySelector('.fm-pane-mode[data-pane="' + paneId + '"]');
                    if (modeSel2) modeSel2.value = 'vfs';
                }
                await this.navigateVfs(paneId, '.trash');
            } else {
                // Server trash (or both — default to server)
                if (paneState.mode !== 'server') {
                    paneState.mode = 'server';
                    var modeSel = this.panel.querySelector('.fm-pane-mode[data-pane="' + paneId + '"]');
                    if (modeSel) modeSel.value = 'server';
                }
                await this.ensureTrashDir();
                await this.navigateTo(paneId, this.trashDirName);
            }
        },

        normalizeServerPath: function(path) {
            if (!path) return '';
            return String(path)
                .replace(/\\/g, '/')
                .replace(/^\/+/, '')
                .replace(/\/{2,}/g, '/')
                .replace(/\/+$/, '');
        },

        canonicalizeServerBrowsePath: function(path) {
            var normalized = this.normalizeServerPath(path);
            if (!normalized) return '';
            if (normalized.charAt(0) === '~') return normalized;
            try {
                if (window.userManager &&
                    typeof window.userManager.resolveHomeVfsPathFromRemote === 'function' &&
                    typeof window.userManager.resolveHomeRemoteStoragePath === 'function') {
                    var vfsPath = String(window.userManager.resolveHomeVfsPathFromRemote(normalized) || '').trim();
                    if (vfsPath) {
                        var explicitRemote = String(window.userManager.resolveHomeRemoteStoragePath(vfsPath) || '').trim();
                        if (explicitRemote) {
                            return this.normalizeServerPath(explicitRemote);
                        }
                    }
                }
            } catch (_canonicalizeErr) {
                // ignore and keep normalized path
            }
            return normalized;
        },

        getEntryDisplayName: function(entry) {
            if (!entry) return '';
            if (entry.name) return entry.name.replace(/\/$/g, '');
            if (entry._vfsFullPath) {
                var normalizedVfs = this.normalizePanePath(entry._vfsFullPath);
                return normalizedVfs.split('/').pop() || normalizedVfs;
            }
            if (entry._serverFullPath) {
                var normalized = this.normalizeServerPath(entry._serverFullPath);
                return normalized.split('/').pop() || normalized;
            }
            return '';
        },

        resolveServerFilePath: function(entry, paneId) {
            if (entry && entry._serverFullPath) {
                return this.normalizeServerPath(entry._serverFullPath);
            }
            var paneState = this.getPaneState(paneId || this.state.activePane);
            var cleanName = this.getEntryDisplayName(entry);
            return paneState && paneState.path ? this.normalizeServerPath(paneState.path + '/' + cleanName) : this.normalizeServerPath(cleanName);
        },

        buildEntryFromServerPath: function(fullPath) {
            var normalized = this.normalizeServerPath(fullPath);
            var cleanName = normalized.split('/').pop() || normalized;
            return { name: cleanName, isDir: false, _serverFullPath: normalized };
        },

        buildEntryFromVfsPath: function(fullPath) {
            var normalized = this.normalizePanePath(fullPath);
            var cleanName = normalized.split('/').pop() || normalized;
            return { name: cleanName, isDir: false, _vfsFullPath: normalized };
        },

        inferOpenApp: function(fullPath, preferredApp) {
            if (preferredApp === 'paint' || preferredApp === 'notepad' || preferredApp === 'media' || preferredApp === 'pdf' || preferredApp === 'character' || preferredApp === 'viewer') {
                return preferredApp;
            }
            if (preferredApp && this.getInstalledAppById(preferredApp)) return preferredApp;
            var normalized = this.normalizeServerPath(fullPath);
            var ext = normalized.split('.').pop().toLowerCase();
            var imageExts = ['jpg','jpeg','png','gif','webp','avif','bmp','svg'];
            var audioExts = ['mp3','wav','ogg','flac','aac','m4a','opus','wma'];
            var videoExts = ['mp4','mkv','webm','avi','mov','wmv','mpeg','mpg','m4v'];
            var textExts = ['txt','md','css','js','html','htm','xml','json','csv','log','ini','cfg','conf','yaml','yml','toml','sh','bat','ps1','py','rb','php','c','cpp','h','java','ts','tsx','jsx','sql','env'];
            if (imageExts.indexOf(ext) !== -1) return 'paint';
            if (audioExts.indexOf(ext) !== -1 || videoExts.indexOf(ext) !== -1) return 'media';
            if (ext === 'pdf') return 'pdf';
            if (textExts.indexOf(ext) !== -1) return 'notepad';
            return 'viewer';
        },

        getInstalledAppById: function(appId) {
            if (!appId || typeof window.getInstalledApps !== 'function') return null;
            var apps = window.getInstalledApps() || [];
            for (var i = 0; i < apps.length; i++) {
                if (apps[i] && String(apps[i].id || '') === String(appId)) return apps[i];
            }
            return null;
        },

        recordRecentStorageDocument: function(backend, fullPath, app, source) {
            var normalizedBackend = String(backend || '').toLowerCase().trim() === 'vfs' ? 'vfs' : 'server';
            var normalizedPath = normalizedBackend === 'vfs'
                ? this.normalizePanePath(fullPath)
                : this.normalizeServerPath(fullPath);
            if (!normalizedPath) return;

            if (typeof window.recordRecentDocument === 'function') {
                window.recordRecentDocument({ backend: normalizedBackend, path: normalizedPath }, {
                    action: 'open',
                    app: app || '',
                    source: source || 'file-manager'
                });
                return;
            }

            if (normalizedBackend === 'server' && typeof window.recordRecentServerDocument === 'function') {
                window.recordRecentServerDocument(normalizedPath, {
                    action: 'open',
                    app: app || '',
                    source: source || 'file-manager'
                });
            }
        },

        openServerFile: async function(fullPath, preferredApp) {
            var normalized = this.normalizeServerPath(fullPath);
            if (!normalized) return;

            var entry = this.buildEntryFromServerPath(normalized);
            var app = this.inferOpenApp(normalized, preferredApp);

            if (app === 'paint') {
                await this.openInPaint(entry, this.state.activePane);
                return;
            }
            if (app === 'character') {
                await this.openAsCharacter(entry, this.state.activePane);
                return;
            }
            if (app === 'notepad') {
                await this.openInNotepad(entry, this.state.activePane);
                return;
            }
            if (app === 'media') {
                await this.openInMediaPlayer(entry, this.state.activePane);
                return;
            }
            if (app === 'pdf') {
                await this.openInPdfReader(entry, this.state.activePane);
                return;
            }
            var hostedApp = this.getInstalledAppById(app);
            if (hostedApp) {
                await this.openInHostedApp(entry, this.state.activePane, hostedApp);
                return;
            }

            var self = this;
            try {
                var result = await window.serverFiles.downloadFile(normalized);
                var ext = normalized.split('.').pop().toLowerCase();
                var imageExts = ['jpg','jpeg','png','gif','webp','avif','bmp','svg'];
                if (imageExts.indexOf(ext) !== -1) {
                    var mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml' };
                    var mime = mimeMap[ext] || 'application/octet-stream';
                    var byteChars = atob(result.content);
                    var byteArr = new Uint8Array(byteChars.length);
                    for (var i = 0; i < byteChars.length; i++) byteArr[i] = byteChars.charCodeAt(i);
                    var blob = new Blob([byteArr], { type: mime });
                    var url = URL.createObjectURL(blob);
                    window.open(url, '_blank');
                } else {
                    try {
                        var text = decodeURIComponent(escape(atob(result.content)));
                        var w = window.open('', '_blank');
                        if (w) {
                            w.document.write('<pre style="font-family:Consolas,monospace;white-space:pre-wrap;padding:10px;">' + self.escapeHtml(text) + '</pre>');
                            w.document.title = result.filename || self.getEntryDisplayName(entry);
                        }
                    } catch (decodeErr) {
                        var byteChars2 = atob(result.content);
                        var byteArr2 = new Uint8Array(byteChars2.length);
                        for (var j = 0; j < byteChars2.length; j++) byteArr2[j] = byteChars2.charCodeAt(j);
                        var blob2 = new Blob([byteArr2]);
                        var url2 = URL.createObjectURL(blob2);
                        window.open(url2, '_blank');
                    }
                }
                if (typeof window.recordRecentServerDocument === 'function') {
                    window.recordRecentServerDocument(normalized, {
                        action: 'open',
                        app: 'viewer',
                        source: 'file-manager'
                    });
                }
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Error: ' + err.message, '#f44336', 'white', 3000);
            }
        },

        openCanonicalFile: async function(canonicalPath, preferredApp) {
            if (typeof window.resolveCanonicalStoragePath !== 'function') return;
            var resolved = window.resolveCanonicalStoragePath(canonicalPath, { allowHidden: true });
            if (!resolved || !resolved.backend || !resolved.backendPath) return;

            if (resolved.backend === 'server') {
                await this.openServerFile(resolved.backendPath, preferredApp);
                return;
            }
            if (resolved.backend !== 'vfs') return;

            var normalizedVfsPath = this.normalizePanePath(resolved.backendPath);
            if (!normalizedVfsPath || !this._isPathAllowed(normalizedVfsPath)) {
                if (window.showExperienceNotification) {
                    window.showExperienceNotification('That Main path is not available here.', '#FF9800', 'white', 2600);
                }
                return;
            }

            var entry = this.buildEntryFromVfsPath(normalizedVfsPath);
            var app = this.inferOpenApp(normalizedVfsPath, preferredApp);

            if (app === 'paint') {
                await this.openInPaint(entry, this.state.activePane);
                return;
            }
            if (app === 'character') {
                await this.openAsCharacter(entry, this.state.activePane);
                return;
            }
            if (app === 'notepad') {
                await this.openInNotepad(entry, this.state.activePane);
                return;
            }
            if (app === 'media') {
                await this.openInMediaPlayer(entry, this.state.activePane);
                return;
            }
            if (app === 'pdf') {
                await this.openInPdfReader(entry, this.state.activePane);
                return;
            }
            var hostedApp = this.getInstalledAppById(app);
            if (hostedApp) {
                await this.openInHostedApp(entry, this.state.activePane, hostedApp);
                return;
            }

            try {
                var ext = normalizedVfsPath.split('.').pop().toLowerCase();
                var imageExts = ['jpg','jpeg','png','gif','webp','avif','bmp','svg'];
                var textExts = ['txt', 'log', 'md', 'json', 'xml', 'csv', 'ini', 'cfg', 'conf', 'yaml', 'yml', 'js', 'css', 'html', 'htm'];
                if (textExts.indexOf(ext) === -1) {
                    var vfsBlobResult = await this.readVfsBlob(normalizedVfsPath, this.inferMimeFromPath(normalizedVfsPath));
                    window.open(URL.createObjectURL(vfsBlobResult.blob), '_blank');
                    return;
                }
                var vfsResult = await window.virtualFS.read(normalizedVfsPath);
                var data = vfsResult.data;
                var text;
                if (data instanceof ArrayBuffer) {
                    text = new TextDecoder('utf-8').decode(new Uint8Array(data));
                } else if (data instanceof Uint8Array) {
                    text = new TextDecoder('utf-8').decode(data);
                } else {
                    text = String(data);
                }
                var w = window.open('', '_blank');
                if (w) {
                    w.document.write('<pre style="font-family:Consolas,monospace;white-space:pre-wrap;padding:10px;">' + this.escapeHtml(text) + '</pre>');
                    w.document.title = this.getEntryDisplayName(entry);
                }
            } catch (err) {
                if (window.showExperienceNotification) window.showExperienceNotification('Error: ' + err.message, '#f44336', 'white', 3000);
            }
        },

        openContainingFolder: async function(fullPath) {
            var normalized = this.normalizeServerPath(fullPath);
            if (!normalized) return;

            var slashIdx = normalized.lastIndexOf('/');
            var dirPath = slashIdx > -1 ? normalized.substring(0, slashIdx) : '';
            var fileName = slashIdx > -1 ? normalized.substring(slashIdx + 1) : normalized;

            this.open();

            var paneId = this.state.activePane || 'left';
            var paneState = this.getPaneState(paneId);

            if (paneState.mode !== 'server') {
                paneState.mode = 'server';
                var modeSel = this.panel.querySelector('.fm-pane-mode[data-pane="' + paneId + '"]');
                if (modeSel) modeSel.value = 'server';
            }

            await this.navigateTo(paneId, dirPath);

            paneState = this.getPaneState(paneId);
            var entries = paneState.entries || [];
            var index = entries.findIndex(function(e) {
                return e && !e.isDir && e.name.replace(/\/$/g, '') === fileName;
            });

            if (index >= 0) {
                paneState.selectedSet.clear();
                paneState.selectedSet.add(fileName);
                this.setCursor(paneId, index);
                this.renderServerEntries(paneId);
            }
        },

        openContainingCanonicalPath: async function(canonicalPath) {
            if (typeof window.resolveCanonicalStoragePath !== 'function') return;
            var resolved = window.resolveCanonicalStoragePath(canonicalPath, { allowHidden: true });
            if (!resolved || !resolved.backend || !resolved.backendPath) return;

            if (resolved.backend === 'server') {
                await this.openContainingFolder(resolved.backendPath);
                return;
            }
            if (resolved.backend !== 'vfs') return;

            var normalized = this.normalizePanePath(resolved.backendPath);
            if (!normalized || !this._isPathAllowed(normalized)) {
                if (window.showExperienceNotification) {
                    window.showExperienceNotification('That Main path is not available here.', '#FF9800', 'white', 2600);
                }
                return;
            }

            var slashIdx = normalized.lastIndexOf('/');
            var dirPath = slashIdx > -1 ? normalized.substring(0, slashIdx) : '';
            var fileName = slashIdx > -1 ? normalized.substring(slashIdx + 1) : normalized;

            this.open();

            var paneId = this.state.activePane || 'left';
            var paneState = this.getPaneState(paneId);
            if (paneState.mode !== 'vfs') {
                paneState.mode = 'vfs';
                var modeSel = this.panel.querySelector('.fm-pane-mode[data-pane="' + paneId + '"]');
                if (modeSel) modeSel.value = 'vfs';
            }

            await this.navigateVfs(paneId, dirPath);

            paneState = this.getPaneState(paneId);
            var entries = paneState.entries || [];
            var index = entries.findIndex(function(e) {
                return e && !e.isDir && e.name.replace(/\/$/g, '') === fileName;
            });

            if (index >= 0) {
                paneState.selectedSet.clear();
                paneState.selectedSet.add(fileName);
                this.setCursor(paneId, index);
                this.renderServerEntries(paneId);
            }
        },

        showStoragePathContextMenu: function(x, y, fullPath, options) {
            options = options || {};
            var canonicalPath = String(fullPath || '').trim();
            if (!canonicalPath) return;

            if (canonicalPath.indexOf(':/') === -1 || typeof window.resolveCanonicalStoragePath !== 'function') {
                this.showServerPathContextMenu(x, y, canonicalPath, options);
                return;
            }

            var resolved = window.resolveCanonicalStoragePath(canonicalPath, { allowHidden: true });
            if (!resolved || !resolved.backend || !resolved.backendPath) return;
            if (resolved.backend === 'server') {
                this.showServerPathContextMenu(x, y, resolved.backendPath, options);
                return;
            }
            if (resolved.backend !== 'vfs') return;

            var self = this;
            var normalized = this.normalizePanePath(resolved.backendPath);
            if (!normalized || !this._isPathAllowed(normalized)) return;
            var cleanName = normalized.split('/').pop() || normalized;
            var ext = cleanName.split('.').pop().toLowerCase();
            var imageExts = ['jpg','jpeg','png','gif','webp','avif','bmp','svg'];
            var audioExts = ['mp3','wav','ogg','flac','aac','m4a','opus','wma'];
            var videoExts = ['mp4','mkv','webm','avi','mov','wmv','mpeg','mpg','m4v'];
            var textExts = ['txt','md','css','js','html','htm','xml','json','csv','log','ini','cfg','conf','yaml','yml','toml','sh','bat','ps1','py','rb','php','c','cpp','h','java','ts','tsx','jsx','sql','env'];
            var isImage = imageExts.indexOf(ext) !== -1;
            var isAudio = audioExts.indexOf(ext) !== -1;
            var isVideo = videoExts.indexOf(ext) !== -1;
            var isMedia = isAudio || isVideo;
            var isPdf = ext === 'pdf';
            var isText = textExts.indexOf(ext) !== -1;
            var isJson = ext === 'json';
            var preferredApp = options.preferredApp || self.inferOpenApp(normalized, '');

            this.closeContextMenu();

            var menu = document.createElement('div');
            menu.className = 'fm-context-menu';
            var items = [];
            items.push({ label: 'Open', action: function() { self.openCanonicalFile(resolved.canonicalPath || canonicalPath, preferredApp); } });
            items.push({ label: 'Open Containing Folder', icon: '\uD83D\uDCC1', action: function() { self.openContainingCanonicalPath(resolved.canonicalPath || canonicalPath); } });
            items.push({ separator: true });
            items.push({
                label: 'Add Shortcut to Desktop',
                action: function() {
                    if (typeof window.addStorageFileShortcutToDesktop === 'function') {
                        window.addStorageFileShortcutToDesktop(resolved.canonicalPath || canonicalPath, preferredApp);
                    }
                }
            });
            items.push({
                label: 'Add Shortcut to Start Menu',
                action: async function() {
                    if (typeof window.addStorageFileShortcutToStartMenu === 'function') {
                        await window.addStorageFileShortcutToStartMenu(resolved.canonicalPath || canonicalPath, preferredApp);
                    }
                }
            });

            if (isImage || isText || isJson || isMedia || isPdf) {
                items.push({ separator: true });
                if (isImage) items.push({ label: 'Open in Paint', icon: '\uD83C\uDFA8', action: function() { self.openCanonicalFile(resolved.canonicalPath || canonicalPath, 'paint'); } });
                if (isMedia) items.push({ label: 'Open in Media Player', icon: '\uD83C\uDFB5', action: function() { self.openCanonicalFile(resolved.canonicalPath || canonicalPath, 'media'); } });
                if (isPdf) items.push({ label: 'Open in PDF Reader', icon: '\uD83D\uDCD8', action: function() { self.openCanonicalFile(resolved.canonicalPath || canonicalPath, 'pdf'); } });
                if (isText || isJson) items.push({ label: 'Open in Notepad', icon: '\uD83D\uDCDD', action: function() { self.openCanonicalFile(resolved.canonicalPath || canonicalPath, 'notepad'); } });
                if (isJson) items.push({ label: 'Load as Character', icon: '\uD83D\uDC64', action: function() { self.openCanonicalFile(resolved.canonicalPath || canonicalPath, 'character'); } });
            }

            items.forEach(function(item) {
                if (item.separator) {
                    var sep = document.createElement('div');
                    sep.className = 'fm-context-menu-separator';
                    menu.appendChild(sep);
                    return;
                }
                var el = document.createElement('div');
                el.className = 'fm-context-menu-item';
                var labelText = '';
                if (item.icon) labelText += item.icon + ' ';
                labelText += item.label;
                el.textContent = labelText;
                el.addEventListener('click', function(e) {
                    e.stopPropagation();
                    self.closeContextMenu();
                    if (item.action) item.action();
                });
                menu.appendChild(el);
            });

            document.body.appendChild(menu);

            var rect = menu.getBoundingClientRect();
            if (x + rect.width > window.innerWidth) x = window.innerWidth - rect.width - 4;
            if (y + rect.height > window.innerHeight) y = window.innerHeight - rect.height - 4;
            if (x < 0) x = 0;
            if (y < 0) y = 0;
            menu.style.left = x + 'px';
            menu.style.top = y + 'px';

            this._contextMenu = menu;
            var closeFn = function(e) {
                if (!menu.contains(e.target)) {
                    self.closeContextMenu();
                    document.removeEventListener('mousedown', closeFn);
                }
            };
            setTimeout(function() { document.addEventListener('mousedown', closeFn); }, 0);
        },

        showServerPathContextMenu: function(x, y, fullPath, options) {
            var self = this;
            options = options || {};

            var normalized = this.normalizeServerPath(fullPath);
            if (!normalized) return;
            var entry = this.buildEntryFromServerPath(normalized);
            var cleanName = this.getEntryDisplayName(entry);
            var ext = cleanName.split('.').pop().toLowerCase();
            var isInTrash = this.isTrashPath(normalized);
            var imageExts = ['jpg','jpeg','png','gif','webp','avif','bmp','svg'];
            var audioExts = ['mp3','wav','ogg','flac','aac','m4a','opus','wma'];
            var videoExts = ['mp4','mkv','webm','avi','mov','wmv','mpeg','mpg','m4v'];
            var textExts = ['txt','md','css','js','html','htm','xml','json','csv','log','ini','cfg','conf','yaml','yml','toml','sh','bat','ps1','py','rb','php','c','cpp','h','java','ts','tsx','jsx','sql','env'];
            var isImage = imageExts.indexOf(ext) !== -1;
            var isAudio = audioExts.indexOf(ext) !== -1;
            var isVideo = videoExts.indexOf(ext) !== -1;
            var isMedia = isAudio || isVideo;
            var isPdf = ext === 'pdf';
            var isText = textExts.indexOf(ext) !== -1;
            var isJson = ext === 'json';

            this.closeContextMenu();

            var menu = document.createElement('div');
            menu.className = 'fm-context-menu';
            var items = [];
            items.push({ label: 'Open', action: function() { self.openServerFile(normalized, options.preferredApp || ''); } });
            items.push({ label: 'Open Containing Folder', icon: '\uD83D\uDCC1', action: function() { self.openContainingFolder(normalized); } });
            items.push({ separator: true });
            items.push({
                label: 'Add Shortcut to Desktop',
                action: function() {
                    var app = options.preferredApp || self.inferOpenApp(normalized, '');
                    if (typeof window.addServerFileShortcutToDesktop === 'function') {
                        window.addServerFileShortcutToDesktop(normalized, app);
                    }
                }
            });
            items.push({
                label: 'Add Shortcut to Start Menu',
                action: async function() {
                    var app = options.preferredApp || self.inferOpenApp(normalized, '');
                    if (typeof window.addServerFileShortcutToStartMenu === 'function') {
                        await window.addServerFileShortcutToStartMenu(normalized, app);
                    }
                }
            });

            if (isImage || isText || isJson || isMedia || isPdf) {
                items.push({ separator: true });
                if (isImage) items.push({ label: 'Open in Paint', icon: '\uD83C\uDFA8', action: function() { self.openInPaint(entry, self.state.activePane); } });
                if (isMedia) items.push({ label: 'Open in Media Player', icon: '\uD83C\uDFB5', action: function() { self.openInMediaPlayer(entry, self.state.activePane); } });
                if (isPdf) items.push({ label: 'Open in PDF Reader', icon: '\uD83D\uDCD8', action: function() { self.openInPdfReader(entry, self.state.activePane); } });
                if (isText || isJson) items.push({ label: 'Open in Notepad', icon: '\uD83D\uDCDD', action: function() { self.openInNotepad(entry, self.state.activePane); } });
                if (isJson) items.push({ label: 'Load as Character', icon: '\uD83D\uDC64', action: function() { self.openAsCharacter(entry, self.state.activePane); } });
            }

            if (isInTrash && !this.isTrashMetaName(cleanName)) {
                items.push({ separator: true });
                items.push({
                    label: 'Restore',
                    action: async function() {
                        try {
                            var restoredPath = await self.restoreFromTrash(normalized);
                            if (restoredPath && window.showExperienceNotification) {
                                window.showExperienceNotification('Restored: ' + cleanName, '#4CAF50', 'white', 2200);
                            }
                            if (typeof options.onDelete === 'function') {
                                options.onDelete(normalized);
                            }
                        } catch (err) {
                            if (window.showExperienceNotification) window.showExperienceNotification('Restore error: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
            }

            items.push({ separator: true });
            items.push({
                label: isInTrash ? 'Delete Permanently' : 'Move to Trash',
                action: async function() {
                    var isDir = options.isDir === true;
                    if (!isInTrash) {
                        if (!confirm('Move "' + cleanName + '" to Trash?')) return;
                    } else if (!confirm('Delete "' + cleanName + '" permanently?')) {
                        return;
                    }
                    try {
                        if (isInTrash) {
                            await self.deleteTrashFilePermanently(normalized, isDir);
                        } else {
                            await self.moveFileToTrash(normalized, isDir);
                        }
                        if (typeof options.onDelete === 'function') {
                            options.onDelete(normalized);
                        }
                        if (window.showExperienceNotification) {
                            window.showExperienceNotification((isInTrash ? 'Deleted: ' : 'Moved to Trash: ') + cleanName, '#4CAF50', 'white', 2200);
                        }
                    } catch (err) {
                        if (window.showExperienceNotification) window.showExperienceNotification('Delete error: ' + err.message, '#f44336', 'white', 3000);
                    }
                }
            });
            if (!isInTrash) {
                items.push({
                    label: 'Delete Permanently',
                    action: async function() {
                        var isDir = options.isDir === true;
                        if (!confirm('Delete "' + cleanName + '" permanently?')) return;
                        try {
                            self.showProgress('Deleting permanently...');
                            self.updateProgress(1, 1, cleanName);
                            await self.deletePathPermanently('server', normalized, isDir);
                            self.hideProgress();
                            if (typeof options.onDelete === 'function') {
                                options.onDelete(normalized);
                            }
                            if (window.showExperienceNotification) {
                                window.showExperienceNotification('Deleted permanently: ' + cleanName, '#4CAF50', 'white', 2200);
                            }
                        } catch (err) {
                            self.hideProgress();
                            if (window.showExperienceNotification) window.showExperienceNotification('Delete error: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                });
            }

            items.forEach(function(item) {
                if (item.separator) {
                    var sep = document.createElement('div');
                    sep.className = 'fm-context-menu-separator';
                    menu.appendChild(sep);
                    return;
                }
                var el = document.createElement('div');
                el.className = 'fm-context-menu-item';
                var labelText = '';
                if (item.icon) labelText += item.icon + ' ';
                labelText += item.label;
                el.textContent = labelText;
                el.addEventListener('click', function(e) {
                    e.stopPropagation();
                    self.closeContextMenu();
                    if (item.action) item.action();
                });
                menu.appendChild(el);
            });

            document.body.appendChild(menu);

            var rect = menu.getBoundingClientRect();
            if (x + rect.width > window.innerWidth) x = window.innerWidth - rect.width - 4;
            if (y + rect.height > window.innerHeight) y = window.innerHeight - rect.height - 4;
            if (x < 0) x = 0;
            if (y < 0) y = 0;
            menu.style.left = x + 'px';
            menu.style.top = y + 'px';

            this._contextMenu = menu;
            var closeFn = function(e) {
                if (!menu.contains(e.target)) {
                    self.closeContextMenu();
                    document.removeEventListener('mousedown', closeFn);
                }
            };
            setTimeout(function() { document.addEventListener('mousedown', closeFn); }, 0);
        },

        getPaneState: function(paneId) {
            return paneId === 'left' ? this.state.left : this.state.right;
        },

        getPaneEl: function(paneId) {
            return paneId === 'left' ? this.leftPane : this.rightPane;
        },

        formatSize: function(bytes) {
            if (bytes === 0) return '0';
            if (bytes < 1024) return bytes + ' B';
            if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
            if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB';
            return (bytes / 1073741824).toFixed(1) + ' GB';
        },

        formatDate: function(isoString) {
            try {
                var d = new Date(isoString);
                if (isNaN(d.getTime())) return '';
                var y = d.getFullYear().toString().slice(2);
                var m = ('0' + (d.getMonth() + 1)).slice(-2);
                var day = ('0' + d.getDate()).slice(-2);
                var h = ('0' + d.getHours()).slice(-2);
                var min = ('0' + d.getMinutes()).slice(-2);
                return y + '-' + m + '-' + day + ' ' + h + ':' + min;
            } catch (e) { return ''; }
        },

        // ========================
        // PREFERENCES
        // ========================
        loadPreferences: function() {
            try {
                var saved = appStorage.getItem('coc_fm_prefs');
                if (saved) {
                    var prefs = JSON.parse(saved);
                    if (!this.applySerializedPaneLocation(this.state.left, prefs.leftLocation)) {
                        this.state.left.path = prefs.leftPath || '';
                        this.state.left.mode = prefs.leftMode || 'vfs';
                    }
                    if (!this.applySerializedPaneLocation(this.state.right, prefs.rightLocation)) {
                        this.state.right.path = prefs.rightPath || '';
                        this.state.right.mode = prefs.rightMode || 'server';
                    }
                    this.state.activePane = prefs.activePane === 'right' ? 'right' : 'left';
                }
            } catch (e) { /* ignore */ }

            if (this.state.left.mode !== 'server' && this.state.left.mode !== 'vfs' && this.state.left.mode !== 'local') {
                this.state.left.mode = 'vfs';
            }
            if (this.state.right.mode !== 'server' && this.state.right.mode !== 'vfs' && this.state.right.mode !== 'local') {
                this.state.right.mode = 'server';
            }
            if (this.state.left.mode === 'vfs' && (!this.state.left.path || !this._isPathAllowed(this.state.left.path))) {
                this.state.left.path = this.getHomeRootPath();
            }
            if (this.state.right.mode === 'vfs' && (!this.state.right.path || !this._isPathAllowed(this.state.right.path))) {
                this.state.right.path = this.getHomeRootPath();
            }

            this.setPaneModeValue('left', this.state.left.mode);
            this.setPaneModeValue('right', this.state.right.mode);
        },

        savePreferences: function() {
            try {
                appStorage.setItem('coc_fm_prefs', JSON.stringify({
                    leftPath: this.state.left.path,
                    rightPath: this.state.right.path,
                    leftMode: this.state.left.mode,
                    rightMode: this.state.right.mode,
                    leftLocation: this.serializePaneLocation(this.state.left),
                    rightLocation: this.serializePaneLocation(this.state.right),
                    activePane: this.state.activePane === 'right' ? 'right' : 'left'
                }));
            } catch (e) { /* ignore */ }
        }
    };

    // Keyboard shortcut: Ctrl+Shift+F
    document.addEventListener('keydown', function(e) {
        if (e.ctrlKey && e.shiftKey && (e.key === 'f' || e.key === 'F')) {
            // Don't trigger if typing in an input
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
            e.preventDefault();
            FM.toggle();
        }
    });

    function initFileManagerAfterSystemRoaming() {
        var readyPromise = (typeof window.waitForSystemRoamingReady === 'function')
            ? window.waitForSystemRoamingReady()
            : ((window.systemRoamingReady && typeof window.systemRoamingReady.then === 'function')
                ? window.systemRoamingReady
                : Promise.resolve());
        Promise.resolve(readyPromise).catch(function () {
            return false;
        }).then(function () {
            FM.init();
        });
    }

    // Initialize when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function() { initFileManagerAfterSystemRoaming(); });
    } else {
        initFileManagerAfterSystemRoaming();
    }

    // Export toggle for external use
    window.toggleFileManager = function() { FM.toggle(); };
    window.fileManager = {
        toggle: function() { FM.toggle(); },
        open: function() { FM.open(); },
        goHome: function(paneId) { FM.goHome(paneId || FM.state.activePane); },
        openCanonicalFile: function(canonicalPath, preferredApp) { return FM.openCanonicalFile(canonicalPath, preferredApp); },
        openServerFile: function(fullPath, preferredApp) { return FM.openServerFile(fullPath, preferredApp); },
        openContainingFolder: function(fullPath) { return FM.openContainingFolder(fullPath); },
        openContainingCanonicalPath: function(canonicalPath) { return FM.openContainingCanonicalPath(canonicalPath); },
        showStoragePathContextMenu: function(x, y, fullPath, options) { return FM.showStoragePathContextMenu(x, y, fullPath, options || {}); },
        showServerPathContextMenu: function(x, y, fullPath, options) { return FM.showServerPathContextMenu(x, y, fullPath, options || {}); },
        openTrashFolder: function() { return FM.openTrashFolder(); },
        emptyTrash: function() { return FM.emptyTrash(); },
        restoreFromTrash: function(fullPath) { return FM.restoreFromTrash(fullPath); },
        getTrashStats: function() { return FM.getTrashStats(); }
    };
})();

