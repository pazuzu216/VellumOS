(function () {
    'use strict';

    // In-memory handout cache — populated from the host via IPC on subscribe and on each update.
    var _handouts = [];
    const selected = new Set();
    let visible = [];

    function updateSelection() {
        const hidden = selected.size - visible.filter(h => selected.has(h.id)).length;
        const send = document.getElementById('send-selected');
        send.disabled = !selected.size;
        send.textContent = 'Distribute selected (' + selected.size + ')';
        document.querySelectorAll('.h-item').forEach(item => {
            const button = item.querySelector('.btn-distribute');
            const included = item.querySelector('.h-select').checked;
            button.textContent = included && selected.size > 1 ? 'Distribute (' + selected.size + ')' : 'Distribute';
            button.disabled = selected.size > 1 && !included;
        });
        document.getElementById('select-visible').disabled = !visible.length;
        document.getElementById('clear-selected').disabled = !selected.size;
        document.getElementById('hidden-selected').textContent = hidden ? hidden + ' hidden' : '';
    }
    var currentFilter = { campaign: '', adventure: '', chapter: '' };
    var uploadSequence = 0;
    var pendingUploadRequestId = '';
    var pendingUploadTimer = null;
    var latestSnapshotRevision = 0;
    var appliedSnapshotRevision = 0;
    var pendingSnapshot = null;

    function receiveHandouts(data) {
        if (!data || typeof data !== 'object') return;
        var revision = Number(data.snapshotRevision) || 0;
        if (revision && revision < latestSnapshotRevision) return;
        if (data.type === 'handouts-update-part') {
            if (!Number.isSafeInteger(revision) || revision <= appliedSnapshotRevision ||
                    !Number.isInteger(data.partCount) || data.partCount < 1 || data.partCount > 4096 ||
                    !Number.isInteger(data.partIndex) || data.partIndex < 0 || data.partIndex >= data.partCount ||
                    typeof data.text !== 'string' || data.text.length > 8000) return;
            latestSnapshotRevision = revision;
            if (!pendingSnapshot || pendingSnapshot.revision !== revision) {
                pendingSnapshot = { revision: revision, count: data.partCount, parts: new Array(data.partCount), received: 0 };
            }
            if (pendingSnapshot.count !== data.partCount) return;
            if (typeof pendingSnapshot.parts[data.partIndex] !== 'string') pendingSnapshot.received++;
            pendingSnapshot.parts[data.partIndex] = data.text;
            if (pendingSnapshot.received !== pendingSnapshot.count) return;
            var complete = pendingSnapshot.parts.join('');
            pendingSnapshot = null;
            try {
                var snapshot = JSON.parse(complete);
                if (snapshot.type !== 'handouts-update' || snapshot.snapshotRevision !== revision || !Array.isArray(snapshot.handouts)) {
                    throw new Error('Invalid archive update');
                }
                receiveHandouts(snapshot);
            } catch (error) {
                setUploadStatus('Archive refresh failed: invalid update.', true);
            }
            return;
        }
        if (!Array.isArray(data.handouts)) return;
        pendingSnapshot = null;
        latestSnapshotRevision = revision || latestSnapshotRevision;
        appliedSnapshotRevision = revision || appliedSnapshotRevision;
        _handouts = data.handouts;
        const available = new Set(_handouts.map(h => h.id));
        for (const id of selected) if (!available.has(id)) selected.delete(id);
        renderList();
    }

    // Send a fire-and-forget action message to the host window (parent frame).
    function sendToHost(msg) {
        var target = (window.parent !== window) ? window.parent : (window.opener || null);
        if (target) try { target.postMessage(msg, '*'); } catch (e) {}
    }

    function sendAction(action, extra) {
        var msg = Object.assign({ type: 'coc-app-keeper-handout-action', action: action }, extra || {});
        sendToHost(msg);
    }

    function setUploadStatus(message, isError) {
        var status = document.getElementById('upload-status');
        if (status) {
            status.textContent = String(message || '');
            status.classList.toggle('error', !!isError);
        }
        var button = document.getElementById('upload-btn');
        if (button) {
            button.disabled = !!pendingUploadRequestId;
            button.textContent = pendingUploadRequestId ? 'Uploading...' : '\u21e7 Upload';
        }
    }

    function currentScope() {
        return {
            campaign: (document.getElementById('filter-campaign') || {}).value || '',
            adventure: (document.getElementById('filter-adventure') || {}).value || '',
            chapter: (document.getElementById('filter-chapter') || {}).value || ''
        };
    }

    function handleUploadResult(event) {
        var target = (window.parent !== window) ? window.parent : (window.opener || null);
        if (!target || event.source !== target) return;
        var data = event.data || {};
        if (data.type === 'coc-host-keeper-handout-sent' && Array.isArray(data.ids)) {
            data.ids.forEach(id => selected.delete(id));
            renderList();
            return;
        }
        if (data.type !== 'coc-host-keeper-handout-upload-result') return;
        if (!pendingUploadRequestId || data.requestId !== pendingUploadRequestId) return;
        if (pendingUploadTimer) clearTimeout(pendingUploadTimer);
        pendingUploadTimer = null;
        pendingUploadRequestId = '';
        if (data.success) {
            var uploaded = Math.max(0, Number(data.uploadedCount) || 0);
            var failed = Math.max(0, Number(data.failedCount) || 0);
            setUploadStatus(
                failed ? ('Uploaded ' + uploaded + ', failed ' + failed + '.') : ('Uploaded ' + uploaded + ' handout' + (uploaded === 1 ? '.' : 's.')),
                failed > 0
            );
        } else {
            setUploadStatus('Upload failed: ' + String(data.error || 'unknown error'), true);
        }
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
        var seen = Object.create(null), out = [];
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

        updateChoices('campaign', 'All campaigns', all);
        var campaign = all.filter(h => !currentFilter.campaign || h.campaign === currentFilter.campaign);
        updateChoices('adventure', 'All adventures', campaign);
        updateChoices('chapter', 'All chapters', campaign.filter(h => !currentFilter.adventure || h.adventure === currentFilter.adventure));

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

        visible = filtered;
        updateSelection();
        listEl.innerHTML = '';

        if (all.length === 0) {
            emptyEl.textContent = 'No handouts yet. Click \u201CUpload\u201D to add files.';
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
        updateSelection();
    }

    function buildItem(h) {
        var kind = mimeKind(h.mimeType);
        var thumbSrc = getThumbSrc(h);

        var item = document.createElement('div');
        item.className = 'h-item';
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.className = 'h-select';
        check.setAttribute('aria-label', 'Select ' + h.name);
        check.checked = selected.has(h.id);
        check.onchange = () => {
            if (check.checked) selected.add(h.id);
            else selected.delete(h.id);
            updateSelection();
        };
        item.append(check);

        // Preview thumbnail
        var preview = document.createElement('div');
        preview.className = 'h-preview';
        preview.onclick = function () { openHandout(h); };
        if (kind === 'image' && thumbSrc) {
            var img = document.createElement('img');
            img.src = thumbSrc;
            img.alt = h.name || 'Handout';
            img.onerror = function () {
                preview.innerHTML = '';
                var ico = document.createElement('div');
                ico.className = 'h-icon-large';
                ico.textContent = '\uD83D\uDDBC\uFE0F';
                preview.appendChild(ico);
            };
            preview.appendChild(img);
        } else {
            var ico = document.createElement('div');
            ico.className = 'h-icon-large';
            ico.textContent = kind === 'audio' ? '\uD83C\uDFB5' : kind === 'video' ? '\uD83C\uDFAC' : kind === 'text' ? '\uD83D\uDCC4' : '\uD83D\uDCCE';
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
        scope.textContent = scopeParts.length ? scopeParts.join(' \u203A ') : '';
        if (scope.textContent) info.appendChild(scope);

        var meta = document.createElement('div');
        meta.className = 'h-meta';
        var distCount = (h.distributedTo && h.distributedTo.length) ? h.distributedTo.length : 0;
        meta.textContent = formatDate(h.timestamp) + (distCount ? ' \u00B7 sent to ' + distCount : '');
        info.appendChild(meta);

        var actions = document.createElement('div');
        actions.className = 'h-actions';

        var viewBtn = makeBtn('View', 'btn-primary', function () { openHandout(h); });
        var distBtn = makeBtn('Distribute', 'btn-distribute', function () {
            if (selected.size > 1) {
                if (selected.has(h.id)) document.getElementById('send-selected').click();
                return;
            }
            sendAction('distribute', { id: h.id });
        });
        var delBtn  = makeBtn('Delete',     'btn-danger',     function () { sendAction('delete', { id: h.id }); });
        actions.appendChild(viewBtn);
        actions.appendChild(distBtn);
        actions.appendChild(makeBtn('Rename', 'btn-rename', function () {
            sendAction('rename', { id: h.id });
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

    function updateChoices(key, allLabel, rows) {
        var select = document.getElementById('choose-' + key);
        const choices = getUniqueValues(rows, key);
        // A focus refresh must not replace options under an open native picker.
        if (select.options.length !== choices.length + 1 ||
            choices.some((value, i) => select.options[i + 1].value !== value)) {
            select.replaceChildren(new Option(allLabel, ''), ...choices.map(value => new Option(value, value)));
        }
        select.value = currentFilter[key];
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

        imgContainer.addEventListener('wheel', function (e) {
            e.preventDefault();
            e.stopPropagation();
            var delta = e.deltaY > 0 ? 0.9 : 1.1;
            scale = Math.min(Math.max(0.5, scale * delta), 5);
            updateTransform();
        }, { passive: false });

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
            if (isDragging) { isDragging = false; imgContainer.style.cursor = 'grab'; }
        }
        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);

        function closeViewer() {
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
            overlay.remove();
        }

        var closeBtn = document.createElement('button');
        closeBtn.textContent = '\u2715';
        closeBtn.style.cssText = 'position:absolute;top:20px;right:20px;width:50px;height:50px;background:rgba(244,67,54,0.9);color:white;border:2px solid white;border-radius:50%;cursor:pointer;font-size:24px;font-weight:bold;z-index:10000;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 8px rgba(0,0,0,0.3);';
        closeBtn.onclick = function (e) { e.stopPropagation(); closeViewer(); };

        overlay.onclick = function (e) {
            if (e.target === overlay || e.target === imgContainer) closeViewer();
        };

        document.addEventListener('keydown', function escHandler(e) {
            if (e.key === 'Escape') { closeViewer(); document.removeEventListener('keydown', escHandler); }
        });

        imgContainer.appendChild(img);
        overlay.appendChild(imgContainer);
        overlay.appendChild(closeBtn);
        document.body.appendChild(overlay);
    }

    // ---- UI: open handout ----

    function openHandout(h) {
        var kind = mimeKind(h.mimeType);
        var src = getMediaSrc(h);

        if (kind === 'image') {
            if (!src) { alert('No image content available for this handout.'); return; }
            openImageViewer(src, h.name);
            return;
        }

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
            link.href = src;
            link.target = '_blank';
            link.style.cssText = 'color:#fff;font-size:16px;padding:20px;display:block;word-break:break-all;';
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

    // ---- Filter ----

    function clearFilter() {
        currentFilter = { campaign: '', adventure: '', chapter: '' };
        ['filter-campaign', 'filter-adventure', 'filter-chapter'].forEach(function (id) {
            var el = document.getElementById(id);
            if (el) el.value = '';
        });
        renderList();
    }

    // ---- Init ----

    function init() {
        var sdk = new CocAppSDK();
        sdk.setTitle('Handout Archive');
        document.getElementById('select-visible').onclick = () => {
            visible.forEach(h => selected.add(h.id));
            renderList();
        };
        document.getElementById('clear-selected').onclick = () => {
            selected.clear();
            renderList();
        };
        document.getElementById('send-selected').onclick = () => {
            if (selected.size) sendAction('distribute-many', { ids: [...selected] });
        };

        function applyTheme(t) {
            document.body.classList.toggle('dark-mode', t === 'dark');
        }
        sdk.getTheme().then(applyTheme).catch(function () {});
        sdk.on('theme', applyTheme);

        // Subscribe to the keeper-handouts IPC channel.
        // The host immediately pushes the current handout list on subscribe,
        // then pushes updates whenever handouts are uploaded, distributed, or deleted.
        sdk.ipc.subscribe('keeper-handouts');
        sdk.on('channel', function (e) {
            if (e && e.channel === 'keeper-handouts') receiveHandouts(e.data);
        });

        // Request current list from host immediately on open
        sendAction('refresh');
        // A suspended IPC queue is bounded; focus must fetch a complete current snapshot.
        sdk.on('focus', function () { sendAction('refresh'); });

        // Upload button — sends current scope values so the host can categorise the file.
        var uploadBtn = document.getElementById('upload-btn');
        var uploadInput = document.getElementById('handout-upload-input');
        if (uploadBtn) uploadBtn.onclick = function () {
            if (!uploadInput || pendingUploadRequestId) return;
            uploadInput.value = '';
            uploadInput.click();
        };
        if (uploadInput) uploadInput.onchange = function () {
            var files = Array.prototype.slice.call(uploadInput.files || []);
            if (!files.length) return;
            var scope = currentScope();
            pendingUploadRequestId = 'keeper-upload-' + Date.now() + '-' + (++uploadSequence);
            setUploadStatus('Uploading ' + files.length + ' file' + (files.length === 1 ? '...' : 's...'), false);
            pendingUploadTimer = setTimeout(function () {
                pendingUploadTimer = null;
                pendingUploadRequestId = '';
                setUploadStatus('Upload failed: host response timed out.', true);
            }, 90000);
            sendAction('upload-files', {
                requestId: pendingUploadRequestId,
                campaign: scope.campaign,
                adventure: scope.adventure,
                chapter: scope.chapter,
                files: files
            });
            uploadInput.value = '';
        };
        window.addEventListener('message', handleUploadResult);

        // Scope / filter controls — Enter applies, Show All clears.
        var clearBtn = document.getElementById('filter-clear');
        if (clearBtn) clearBtn.onclick = clearFilter;

        var fields = ['campaign', 'adventure', 'chapter'];
        fields.forEach(function (key, index) {
            var input = document.getElementById('filter-' + key);
            var select = document.getElementById('choose-' + key);
            function commit(value) {
                const trimmed = value.trim();
                const matches = Array.from(select.options).filter(option =>
                    option.value.toLowerCase() === trimmed.toLowerCase());
                const next = matches.length === 1 ? matches[0].value : trimmed;
                input.value = next;
                if (next === currentFilter[key]) return;
                currentFilter[key] = next;
                fields.slice(index + 1).forEach(function (child) {
                    currentFilter[child] = '';
                    document.getElementById('filter-' + child).value = '';
                });
                renderList();
            }
            input.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') commit(input.value);
            });
            input.addEventListener('change', () => commit(input.value));
            select.addEventListener('change', () => commit(select.value));
        });

        // Static overlay close
        var overlay = document.getElementById('fullscreen-overlay');
        if (overlay) overlay.onclick = function (e) {
            if (e.target === overlay) closeFullscreen();
        };
        var closeBtn = document.getElementById('fullscreen-close');
        if (closeBtn) closeBtn.onclick = closeFullscreen;

        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') closeFullscreen();
        });

        renderList();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
