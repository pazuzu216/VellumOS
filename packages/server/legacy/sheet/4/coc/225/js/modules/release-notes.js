(function () {
    'use strict';
    const categories = ['Added', 'Changed', 'Fixed', 'Security / Privacy', 'VellumOS Apps',
        'Entropy / RNG', 'Deployment / Developer Experience', 'Migration Notes', 'Verification'];
    const clean = (s, n) => typeof s === 'string' && s === s.trim() && s.length > 0 && s.length <= n && !/[\x00-\x1f\x7f]/.test(s);
    const fields = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every(k => keys.includes(k));
    const key = r => JSON.stringify([r.component, r.version, r.build || '']);
    function validate(feed) {
        if (!fields(feed, ['schema', 'releases']) || feed.schema !== 1 || !Array.isArray(feed.releases)) throw Error('Invalid release notes feed');
        const releases = new Set(), ids = new Set();
        for (const r of feed.releases) {
            if (!fields(r, ['component', 'version', 'date', 'build', 'notes']) || !clean(r.component, 80) ||
                !clean(r.version, 64) || !/^\d{4}-\d{2}-\d{2}$/.test(r.date) || !Number.isFinite(Date.parse(r.date)) ||
                new Date(r.date).toISOString().slice(0, 10) !== r.date ||
                (r.component === 'VellumOS' ? !/^[0-9a-f]{16}$/.test(r.build) : r.build !== undefined) ||
                !Array.isArray(r.notes) || !r.notes.length || releases.has(key(r))) throw Error('Invalid or duplicate release');
            releases.add(key(r));
            for (const n of r.notes) {
                if (!fields(n, ['id', 'category', 'text']) || !clean(n.id, 100) || !/^[a-z0-9][a-z0-9-]*$/.test(n.id) ||
                    !categories.includes(n.category) || !clean(n.text, 500) || ids.has(n.id)) throw Error('Invalid or duplicate release note');
                ids.add(n.id);
            }
        }
        return feed;
    }
    if (typeof module === 'object' && module.exports) { module.exports = { validate, key }; return; }
    const trigger = document.getElementById('showReleaseNotesBtn');
    const panel = document.getElementById('releaseNotesPanel');
    if (!trigger || !panel) return;

    // One replaceable record; a quota or permission error must never block online reading.
    function snapshot(record) {
        return new Promise((resolve, reject) => {
            const open = indexedDB.open('vellumos-release-notes', 1);
            open.onupgradeneeded = () => open.result.createObjectStore('feed');
            open.onerror = open.onblocked = () => reject(Error('Storage unavailable'));
            open.onsuccess = () => {
                const db = open.result;
                try {
                    const tx = db.transaction('feed', record ? 'readwrite' : 'readonly');
                    const store = tx.objectStore('feed');
                    const req = record ? store.put(record, 'latest') : store.get('latest');
                    tx.oncomplete = () => { db.close(); resolve(req.result); };
                    tx.onabort = tx.onerror = () => { db.close(); reject(Error('Storage unavailable')); };
                } catch (error) { db.close(); reject(error); }
            };
        });
    }
    const el = (tag, text) => {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = text;
        return node;
    };
    const tools = el('div'), label = el('label', 'Component'), filter = el('select'), retry = el('button', 'Retry');
    tools.className = 'rn-tools';
    filter.id = 'rn-component'; label.htmlFor = filter.id;
    tools.append(label, filter, retry);
    const body = el('div'), status = el('p'), list = el('div');
    body.className = 'rn-body'; body.tabIndex = 0;
    status.setAttribute('role', 'status');
    body.append(status, list);
    panel.querySelector('.rn-content').append(tools, body);
    let latest = null, request = null;
    function render() {
        const entries = (latest?.feed.releases || []).slice().sort((a, b) => b.date.localeCompare(a.date));
        const selected = filter.value;
        const names = [...new Set(entries.map(r => r.component))].sort();
        filter.replaceChildren(new Option('All components', ''), ...names.map(n => new Option(n, n)));
        if (names.includes(selected)) filter.value = selected;
        list.replaceChildren();
        if (latest && !entries.length) list.append(el('p', 'No releases published yet.'));
        for (const r of entries.filter(r => !filter.value || r.component === filter.value)) {
            const group = el('section'), notes = el('ul');
            group.append(el('h3', r.component + ' ' + r.version),
                el('small', 'Released ' + r.date + (r.build ? ' \u00b7 Build ' + r.build : '')), notes);
            for (const n of r.notes) {
                const li = el('li');
                li.append(el('strong', n.category + ': '), document.createTextNode(n.text));
                notes.append(li);
            }
            list.append(group);
        }
    }
    async function load() {
        request?.abort();
        const run = new AbortController();
        request = run;
        const timeout = setTimeout(() => run.abort(), 8000);
        status.textContent = 'Checking for release notes\u2026';
        retry.hidden = true;
        try {
            const response = await fetch('/vellumos-release-notes.json', { cache: 'no-store', signal: run.signal });
            if (!response.ok) throw Error('Feed unavailable');
            const feed = validate(await response.json());
            if (run !== request) return;
            latest = { feed, at: new Date().toISOString() };
            status.textContent = '';
            render();
            snapshot(latest).catch(() => {});
        } catch (_) {
            if (run !== request) return;
            if (!latest) {
                const cached = await Promise.race([snapshot().catch(() => null), new Promise(resolve => setTimeout(resolve, 1000, null))]);
                if (run !== request) return;
                if (cached && Number.isFinite(Date.parse(cached.at))) {
                    try { validate(cached.feed); latest = cached; } catch (_) { /* Ignore invalid saved data. */ }
                }
            }
            status.textContent = (navigator.onLine ? 'Release notes unavailable' : 'Offline') +
                (latest ? ' \u00b7 last updated ' + new Date(latest.at).toLocaleString() : ' \u00b7 no saved copy.');
            retry.hidden = false;
            render();
        } finally { clearTimeout(timeout); }
    }
    filter.onchange = render;
    retry.onclick = load;
    panel.querySelector('.btn-close').onclick = () => window.closePanel(panel);
    panel.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.stopPropagation();
        window.closePanel(panel);
    });
    // Taskbar restores and room layout restoration also go through the window manager.
    let wasOpen = false;
    function syncOpenState() {
        const open = panel.classList.contains('open');
        if (!open && panel.classList.contains('minimized')) return;
        if (wasOpen === open) return;
        wasOpen = open;
        if (open) { render(); load(); }
        else { request?.abort(); request = null; }
    }
    new MutationObserver(syncOpenState).observe(panel, { attributes: true, attributeFilter: ['class'] });
    syncOpenState();
    trigger.addEventListener('click', () => {
        if (panel.classList.contains('minimized')) window.restorePanelFromMinimized(panel);
        else if (!panel.classList.contains('open')) window.togglePanelById(panel.id);
        else window.bringToFront(panel);
        if (panel.classList.contains('open')) filter.focus();
    });
})();
