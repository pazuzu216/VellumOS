(function () {
    'use strict';

    // In-memory handout cache — populated from the host via IPC on subscribe and on each update.
    // The host (PWA) is the single source of truth; this app never reads/writes storage directly.
    var _handouts = [];
    var currentFilter = { campaign: '', adventure: '', chapter: '' };
    var filterOpen = false;

    // Send a fire-and-forget action to the host window (parent frame / opener).
    function sendToHost(msg) {
        var target = (window.parent !== window) ? window.parent : (window.opener || null);
        if (target) try { target.postMessage(msg, '*'); } catch (e) {}
    }

    // ---- Data helpers ----

    function mimeKind(mime) {
        mime = (mime || '').toLowerCase();
        if (/^image\//.test(mime)) return 'image';
        if (/^audio\//.test(mime)) return 'audio';
        if (/^video\//.test(mime)) return 'video';
        if (/^text\/|\/pdf$|pdf$|json$|xml$/.test(mime)) return 'text';
        return 'file';
    }

    // Match the PWA's isGeneratedPlaceholderDataUrl — the SVG is URL-encoded so length > 500.
    function isPlaceholder(dataUrl) {
        var v = (dataUrl || '').toString();
        if (!v.startsWith('data:image/svg+xml')) return false;
        return v.indexOf('coc-handout-placeholder') !== -1 ||
               v.indexOf('linearGradient%20id%3D%22g%22') !== -1;
    }

    function getMediaSrc(h) {
        if (h.inlineData) return h.inlineData;
        if (h.imageData && !isPlaceholder(h.imageData)) return h.imageData;
        if (h.fileUrl) return h.fileUrl;
        if (h.serverOrigin && h.serverPath) return h.serverOrigin + h.serverPath;
        return '';
    }

    function getThumbSrc(h) {
        var kind = mimeKind(h.mimeType);
        if (kind === 'image') {
            if (h.imageData && !isPlaceholder(h.imageData)) return h.imageData;
            if (h.inlineData) return h.inlineData;
            if (h.fileUrl) return h.fileUrl;
            if (h.serverOrigin && h.serverPath) return h.serverOrigin + h.serverPath;
        }
        return '';
    }

    function formatDate(ts) {
        if (!ts) return '';
        try { return new Date(ts).toLocaleString(); } catch (e) { return ''; }
    }

    function getUniqueValues(list, key) {
        var seen = {}, out = [];
        list.forEach(function (h) {
            var v = h[key];
            if (v && !seen[v]) { seen[v] = true; out.push(v); }
        });
        return out.sort();
    }

    function isFilterActive() {
        return !!(currentFilter.campaign || currentFilter.adventure || currentFilter.chapter);
    }

    // ---- UI: render list ----

    function renderList() {
        var listEl = document.getElementById('handout-list');
        var emptyEl = document.getElementById('empty-msg');
        var statusEl = document.getElementById('filter-status');
        if (!listEl || !emptyEl) return;

        var all = _handouts;

        updateDatalist('camp-opts', getUniqueValues(all, 'campaign'));
        updateDatalist('adv-opts', getUniqueValues(all, 'adventure'));
        updateDatalist('chap-opts', getUniqueValues(all, 'chapter'));

        var filtered = all.filter(function (h) {
            if (currentFilter.campaign && h.campaign !== currentFilter.campaign) return false;
            if (currentFilter.adventure && h.adventure !== currentFilter.adventure) return false;
            if (currentFilter.chapter && h.chapter !== currentFilter.chapter) return false;
            return true;
        });
        filtered.sort(function (a, b) { return (b.timestamp || 0) - (a.timestamp || 0); });

        if (statusEl) {
            if (isFilterActive()) {
                statusEl.textContent = 'Showing ' + filtered.length + ' of ' + all.length;
            } else {
                statusEl.textContent = all.length + ' handout' + (all.length === 1 ? '' : 's');
            }
        }

        listEl.innerHTML = '';

        if (all.length === 0) {
            emptyEl.textContent = 'No handouts yet. When your Keeper sends handouts, they will appear here. You can also add local media files.';
            emptyEl.style.display = 'block';
            return;
        }
        if (filtered.length === 0) {
            emptyEl.textContent = 'No handouts match the current filter.';
            emptyEl.style.display = 'block';
            return;
        }

        emptyEl.style.display = 'none';
        filtered.forEach(function (h) {
            listEl.appendChild(buildItem(h));
        });
    }

    function buildItem(h) {
        var kind = mimeKind(h.mimeType);
        var thumbSrc = getThumbSrc(h);

        var item = document.createElement('div');
        item.className = 'h-item';

        // Preview thumbnail
        var preview = document.createElement('div');
        preview.className = 'h-preview';
        preview.style.cursor = 'pointer';
        preview.onclick = function () { openHandout(h); };
        if (kind === 'image' && thumbSrc) {
            var img = document.createElement('img');
            img.src = thumbSrc;
            img.alt = h.name || 'Handout';
            img.onerror = function () {
                preview.innerHTML = '';
                var ico = document.createElement('div');
                ico.className = 'h-icon-large';
                ico.textContent = '🖼️';
                preview.appendChild(ico);
            };
            preview.appendChild(img);
        } else {
            var ico = document.createElement('div');
            ico.className = 'h-icon-large';
            ico.textContent = kind === 'audio' ? '🎵' : kind === 'video' ? '🎬' : kind === 'text' ? '📄' : '📎';
            preview.appendChild(ico);
        }
        item.appendChild(preview);

        // Info
        var info = document.createElement('div');
        info.className = 'h-info';

        var name = document.createElement('div');
        name.className = 'h-name';
        name.title = h.name || 'Unnamed';
        name.textContent = (h.name || 'Unnamed') + ' [' + kind.toUpperCase() + ']';
        info.appendChild(name);

        var scope = document.createElement('div');
        scope.className = 'h-scope';
        var scopeParts = [h.campaign, h.adventure, h.chapter].filter(function (v) { return v && v !== 'Unsorted' && v !== 'General' && v !== 'Main'; });
        scope.textContent = scopeParts.length ? scopeParts.join(' / ') : '';
        if (scope.textContent) info.appendChild(scope);

        var meta = document.createElement('div');
        meta.className = 'h-meta';
        meta.textContent = formatDate(h.timestamp) + (h.fromKeeper ? ' · from Keeper' : ' · Local');
        info.appendChild(meta);

        var actions = document.createElement('div');
        actions.className = 'h-actions';

        var openBtn = makeBtn('Open', 'btn-primary', function () { openHandout(h); });
        var saveBtn = makeBtn('Save', '', function () { downloadHandout(h); });
        var delBtn = makeBtn('Delete', 'btn-danger', function () { deleteHandout(h.id); });
        actions.appendChild(openBtn);
        actions.appendChild(saveBtn);
        if (h.fromKeeper) actions.appendChild(makeBtn('Rename', 'btn-rename', function () {
            sendToHost({ type: 'coc-app-handout-action', action: 'rename', id: h.id });
        }));
        actions.appendChild(delBtn);
        info.appendChild(actions);

        item.appendChild(info);
        return item;
    }

    function makeBtn(label, extraClass, onclick) {
        var btn = document.createElement('button');
        btn.className = 'btn-small' + (extraClass ? ' ' + extraClass : '');
        btn.textContent = label;
        btn.onclick = onclick;
        return btn;
    }

    function updateDatalist(id, values) {
        var el = document.getElementById(id);
        if (!el) return;
        el.innerHTML = '';
        values.forEach(function (v) {
            var opt = document.createElement('option');
            opt.value = v;
            el.appendChild(opt);
        });
    }

    // ---- UI: image viewer with zoom and pan ----

    function openImageViewer(src, handoutName) {
        var overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.95);z-index:9999;display:flex;flex-direction:column;overflow:hidden;';

        var imgContainer = document.createElement('div');
        imgContainer.style.cssText = 'flex:1;display:flex;justify-content:center;align-items:center;overflow:hidden;position:relative;cursor:grab;';

        var img = document.createElement('img');
        img.src = src;
        img.alt = handoutName || 'Handout';
        img.style.cssText = 'max-width:100%;max-height:100%;border-radius:8px;transition:transform 0.1s ease-out;user-select:none;-webkit-user-drag:none;';

        var scale = 1, translateX = 0, translateY = 0;
        var isDragging = false, startX = 0, startY = 0, startTX = 0, startTY = 0;

        function updateTransform() {
            img.style.transform = 'translate(' + translateX + 'px, ' + translateY + 'px) scale(' + scale + ')';
        }

        // Wheel zoom
        imgContainer.addEventListener('wheel', function (e) {
            e.preventDefault();
            e.stopPropagation();
            var delta = e.deltaY > 0 ? 0.9 : 1.1;
            scale = Math.min(Math.max(0.5, scale * delta), 5);
            updateTransform();
        }, { passive: false });

        // Mouse drag
        imgContainer.addEventListener('mousedown', function (e) {
            if (scale > 1) {
                isDragging = true;
                startX = e.clientX; startY = e.clientY;
                startTX = translateX; startTY = translateY;
                imgContainer.style.cursor = 'grabbing';
                e.preventDefault();
            }
        });

        function onMouseMove(e) {
            if (isDragging) {
                translateX = startTX + (e.clientX - startX);
                translateY = startTY + (e.clientY - startY);
                updateTransform();
            }
        }
        function onMouseUp() {
            if (isDragging) {
                isDragging = false;
                imgContainer.style.cursor = 'grab';
            }
        }
        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);

        // Touch pinch zoom and drag
        var touchStartDist = 0, touchStartScale = 1;
        imgContainer.addEventListener('touchstart', function (e) {
            if (e.touches.length === 2) {
                touchStartDist = Math.hypot(
                    e.touches[1].clientX - e.touches[0].clientX,
                    e.touches[1].clientY - e.touches[0].clientY
                );
                touchStartScale = scale;
                e.preventDefault();
            } else if (e.touches.length === 1 && scale > 1) {
                isDragging = true;
                startX = e.touches[0].clientX; startY = e.touches[0].clientY;
                startTX = translateX; startTY = translateY;
            }
        }, { passive: false });

        imgContainer.addEventListener('touchmove', function (e) {
            if (e.touches.length === 2) {
                var dist = Math.hypot(
                    e.touches[1].clientX - e.touches[0].clientX,
                    e.touches[1].clientY - e.touches[0].clientY
                );
                scale = Math.min(Math.max(0.5, touchStartScale * (dist / touchStartDist)), 5);
                updateTransform();
                e.preventDefault();
            } else if (e.touches.length === 1 && isDragging) {
                translateX = startTX + (e.touches[0].clientX - startX);
                translateY = startTY + (e.touches[0].clientY - startY);
                updateTransform();
                e.preventDefault();
            }
        }, { passive: false });

        imgContainer.addEventListener('touchend', function () { isDragging = false; });

        function closeViewer() {
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
            overlay.remove();
        }

        // Close button (top-right, red circle like PWA)
        var closeBtn = document.createElement('button');
        closeBtn.textContent = '✕';
        closeBtn.style.cssText = 'position:absolute;top:20px;right:20px;width:50px;height:50px;background:rgba(244,67,54,0.9);color:white;border:2px solid white;border-radius:50%;cursor:pointer;font-size:24px;font-weight:bold;z-index:10000;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 8px rgba(0,0,0,0.3);transition:transform 0.2s,background 0.2s;';
        closeBtn.onmouseover = function () {
            closeBtn.style.transform = 'scale(1.1)';
            closeBtn.style.background = 'rgba(244,67,54,1)';
        };
        closeBtn.onmouseout = function () {
            closeBtn.style.transform = 'scale(1)';
            closeBtn.style.background = 'rgba(244,67,54,0.9)';
        };
        closeBtn.onclick = function (e) { e.stopPropagation(); closeViewer(); };

        // Click on background to close
        overlay.onclick = function (e) {
            if (e.target === overlay || e.target === imgContainer) closeViewer();
        };

        imgContainer.appendChild(img);
        overlay.appendChild(imgContainer);
        overlay.appendChild(closeBtn);
        document.body.appendChild(overlay);
    }

    // ---- UI: open handout ----

    function openHandout(h) {
        var kind = mimeKind(h.mimeType);
        var src = getMediaSrc(h);

        // Images get the zoom/pan viewer
        if (kind === 'image') {
            if (!src) {
                alert('No image content available for this handout.');
                return;
            }
            openImageViewer(src, h.name);
            return;
        }

        // All other types use the static overlay
        var overlay = document.getElementById('fullscreen-overlay');
        var contentEl = document.getElementById('fullscreen-content');
        if (!overlay || !contentEl) return;

        contentEl.innerHTML = '';

        if (!src) {
            var msg = document.createElement('div');
            msg.style.cssText = 'color:#fff;padding:20px;font-size:16px;';
            msg.textContent = 'No content available for this handout.';
            contentEl.appendChild(msg);
        } else if (kind === 'video') {
            var vid = document.createElement('video');
            vid.src = src;
            vid.controls = true;
            vid.autoplay = true;
            contentEl.appendChild(vid);
        } else if (kind === 'audio') {
            var aud = document.createElement('audio');
            aud.src = src;
            aud.controls = true;
            var audWrap = document.createElement('div');
            audWrap.style.cssText = 'padding:20px;background:#1a1a1a;border-radius:8px;';
            var audName = document.createElement('div');
            audName.style.cssText = 'color:#fff;margin-bottom:12px;font-size:14px;';
            audName.textContent = h.name || 'Audio';
            audWrap.appendChild(audName);
            audWrap.appendChild(aud);
            contentEl.appendChild(audWrap);
        } else if (kind === 'text' && src.startsWith('data:')) {
            var pre = document.createElement('pre');
            pre.style.cssText = 'max-width:80vw;max-height:80vh;overflow:auto;background:#fff;color:#000;padding:16px;border-radius:4px;white-space:pre-wrap;font-size:13px;';
            try {
                var b64 = src.split(',')[1];
                pre.textContent = b64 ? atob(b64) : '(empty)';
            } catch (e) {
                pre.textContent = '(Cannot display text content)';
            }
            contentEl.appendChild(pre);
        } else {
            var link = document.createElement('a');
            link.id = 'fullscreen-link';
            link.href = src;
            link.target = '_blank';
            link.textContent = h.name || 'Open file';
            contentEl.appendChild(link);
        }

        overlay.classList.add('open');
    }

    function closeFullscreen() {
        var overlay = document.getElementById('fullscreen-overlay');
        if (overlay) overlay.classList.remove('open');
        var contentEl = document.getElementById('fullscreen-content');
        if (contentEl) contentEl.innerHTML = '';
    }

    // ---- UI: download ----

    function downloadHandout(h) {
        var src = getMediaSrc(h);
        if (!src) { alert('No downloadable content available for this handout.'); return; }
        var a = document.createElement('a');
        a.href = src;
        a.download = h.name || 'handout';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }

    // ---- UI: delete ----

    function deleteHandout(id) {
        if (!confirm('Delete this handout? This cannot be undone.')) return;
        // Optimistic update
        _handouts = _handouts.filter(function (h) { return h.id !== id; });
        renderList();
        // Ask host to persist the delete and broadcast to other subscribers
        sendToHost({ type: 'coc-app-handout-action', action: 'delete', id: id });
    }

    // ---- UI: upload local media ----

    function handleUpload(files) {
        if (!files || !files.length) return;
        var remaining = files.length;

        Array.from(files).forEach(function (file) {
            var reader = new FileReader();
            reader.onload = function (e) {
                var mime = file.type || 'application/octet-stream';
                var isImg = /^image\//.test(mime);
                var rec = {
                    id: 'local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
                    name: file.name,
                    mimeType: mime,
                    inlineData: e.target.result,
                    imageData: isImg ? e.target.result : '',
                    storageMode: 'legacy-inline',
                    fromKeeper: false,
                    timestamp: Date.now(),
                    uploadedAt: Date.now(),
                    campaign: 'Local',
                    adventure: 'General',
                    chapter: 'Main',
                    serverPath: '',
                    serverOrigin: '',
                    fileUrl: '',
                    loginUsername: ''
                };
                // Optimistic update
                _handouts.push(rec);
                remaining--;
                if (remaining === 0) renderList();
                // Ask host to persist and broadcast to other subscribers
                sendToHost({ type: 'coc-app-handout-action', action: 'add-local', handout: rec });
            };
            reader.readAsDataURL(file);
        });
    }

    // ---- Filter ----

    function applyFilter() {
        currentFilter.campaign = (document.getElementById('filter-campaign') || {}).value || '';
        currentFilter.adventure = (document.getElementById('filter-adventure') || {}).value || '';
        currentFilter.chapter = (document.getElementById('filter-chapter') || {}).value || '';
        renderList();
    }

    function clearFilter() {
        currentFilter = { campaign: '', adventure: '', chapter: '' };
        var ids = ['filter-campaign', 'filter-adventure', 'filter-chapter'];
        ids.forEach(function (id) {
            var el = document.getElementById(id);
            if (el) el.value = '';
        });
        renderList();
    }

    function toggleFilter() {
        filterOpen = !filterOpen;
        var section = document.getElementById('filter-section');
        if (section) {
            if (filterOpen) section.classList.add('open');
            else section.classList.remove('open');
        }
        var btn = document.getElementById('filter-toggle-btn');
        if (btn) btn.textContent = filterOpen ? 'Hide Filter' : 'Filter';
    }

    // ---- Init ----

    function init() {
        var sdk = new CocAppSDK();
        sdk.setTitle('Received Handouts');

        function applyTheme(t) {
            document.body.classList.toggle('dark-mode', t === 'dark');
        }
        sdk.getTheme().then(applyTheme).catch(function () {});
        sdk.on('theme', applyTheme);

        // Subscribe to the player-handouts IPC channel.
        // The host immediately pushes the current handout list on subscribe,
        // then pushes updates whenever handouts arrive, are deleted, or added.
        sdk.ipc.subscribe('player-handouts');
        sdk.on('channel', function (e) {
            if (e?.channel === 'player-handouts' && e.data?.type === 'name-update') {
                var current = _handouts.find(h => h.id === e.data.item.id);
                if (current) {
                    current.name = e.data.item.name;
                    renderList();
                }
                return;
            }
            if (e && e.channel === 'player-handouts' && e.data && Array.isArray(e.data.handouts)) {
                _handouts = e.data.handouts;
                renderList();
            }
        });

        // Upload
        var uploadBtn = document.getElementById('upload-btn');
        var fileInput = document.getElementById('file-input');
        if (uploadBtn) uploadBtn.onclick = function () { if (fileInput) fileInput.click(); };
        if (fileInput) fileInput.onchange = function () { handleUpload(this.files); this.value = ''; };

        // Filter toggle
        var filterToggle = document.getElementById('filter-toggle-btn');
        if (filterToggle) filterToggle.onclick = toggleFilter;

        // Filter controls
        var applyBtn = document.getElementById('filter-apply');
        if (applyBtn) applyBtn.onclick = applyFilter;
        var clearBtn = document.getElementById('filter-clear');
        if (clearBtn) clearBtn.onclick = clearFilter;

        ['filter-campaign', 'filter-adventure', 'filter-chapter'].forEach(function (id) {
            var el = document.getElementById(id);
            if (el) el.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') applyFilter();
            });
        });

        // Static overlay (used for audio/video/text/file)
        var overlay = document.getElementById('fullscreen-overlay');
        if (overlay) overlay.onclick = function (e) {
            if (e.target === overlay) closeFullscreen();
        };
        var closeBtn = document.getElementById('fullscreen-close');
        if (closeBtn) closeBtn.onclick = closeFullscreen;

        // Initial render with empty state (replaced when host pushes data)
        renderList();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
