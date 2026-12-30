// ============================================
// PDF READER PANEL
// ============================================

const PDF_READER_JS_CDN_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDF_READER_WORKER_CDN_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
const PDF_READER_TOC_HIDDEN_KEY = 'coc_pdf_reader_toc_hidden';
const PDF_READER_MIN_SCALE = 0.2;
const PDF_READER_MAX_SCALE = 3.0;

let pdfReaderLibraryPromise = null;
let pdfReaderResizeTimer = null;

const pdfReaderState = {
    pdfDoc: null,
    loadingTask: null,
    renderTask: null,
    currentPage: 1,
    pageCount: 0,
    tocEntries: [],
    resizeObserver: null
};

function getPdfReaderPanel() {
    return document.getElementById('pdfReaderPanel');
}

function getPdfReaderElements() {
    const panel = getPdfReaderPanel();
    if (!panel) return null;
    return {
        panel: panel,
        canvas: document.getElementById('pdfReaderCanvas'),
        empty: document.getElementById('pdfReaderEmpty'),
        tocList: document.getElementById('pdfReaderTocList'),
        status: document.getElementById('pdfReaderStatus'),
        fileInput: document.getElementById('pdfReaderFileInput'),
        openServer: document.getElementById('pdfReaderOpenServer'),
        toggleToc: document.getElementById('pdfReaderToggleToc'),
        urlInput: document.getElementById('pdfReaderUrlInput'),
        pageInput: document.getElementById('pdfReaderPageInput'),
        pageCount: document.getElementById('pdfReaderPageCount'),
        prevPage: document.getElementById('pdfReaderPrevPage'),
        nextPage: document.getElementById('pdfReaderNextPage'),
        stageWrap: document.getElementById('pdfReaderStageWrap')
    };
}

function setPdfReaderStatus(text) {
    const status = document.getElementById('pdfReaderStatus');
    if (!status) return;
    status.textContent = text || 'No document loaded';
}

function updatePdfReaderServerButtonVisibility() {
    const serverBtn = document.getElementById('pdfReaderOpenServer');
    if (!serverBtn) return;
    const loggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;
    serverBtn.disabled = !loggedIn;
    serverBtn.title = loggedIn ? 'Open PDF from server' : 'Log in to open server PDF files';
}

function getPdfReaderTocHiddenPreference() {
    try {
        return appStorage.getItem(PDF_READER_TOC_HIDDEN_KEY) === '1';
    } catch (_err) {
        return false;
    }
}

function applyPdfReaderTocVisibility(hidden, options = {}) {
    const panel = getPdfReaderPanel();
    if (!panel) return;

    const shouldHide = hidden === true;
    panel.classList.toggle('pdf-reader-toc-hidden', shouldHide);

    const toggleBtn = document.getElementById('pdfReaderToggleToc');
    if (toggleBtn) {
        toggleBtn.textContent = shouldHide ? 'Show Table of Contents' : 'Hide Table of Contents';
        toggleBtn.title = shouldHide ? 'Show table of contents' : 'Hide table of contents';
    }

    if (options.persist !== false) {
        try {
            appStorage.setItem(PDF_READER_TOC_HIDDEN_KEY, shouldHide ? '1' : '0');
        } catch (_err) {
            // Ignore storage write errors.
        }
    }

    if (options.scheduleRender !== false) {
        schedulePdfReaderRender();
    }
}

function togglePdfReaderTocVisibility() {
    const panel = getPdfReaderPanel();
    if (!panel) return;
    const currentlyHidden = panel.classList.contains('pdf-reader-toc-hidden');
    applyPdfReaderTocVisibility(!currentlyHidden);
}

function closePdfReaderMenus(panel = null) {
    const targetPanel = panel || getPdfReaderPanel();
    if (!targetPanel) return;
    targetPanel.querySelectorAll('.pdf-reader-menu-item.active').forEach((item) => {
        item.classList.remove('active');
    });
}

function cancelPdfReaderRenderTask() {
    if (!pdfReaderState.renderTask) return;
    try {
        if (typeof pdfReaderState.renderTask.cancel === 'function') {
            pdfReaderState.renderTask.cancel();
        }
    } catch (_err) {
        // Ignore render cancel errors.
    }
    pdfReaderState.renderTask = null;
}

function destroyPdfReaderDocument() {
    const currentDoc = pdfReaderState.pdfDoc;
    pdfReaderState.pdfDoc = null;
    if (!currentDoc || typeof currentDoc.destroy !== 'function') return;
    try {
        currentDoc.destroy();
    } catch (_err) {
        // Ignore document destroy errors.
    }
}

function clearPdfReaderDocumentState(options = {}) {
    const keepStatus = options.keepStatus === true;
    const keepToc = options.keepToc === true;

    cancelPdfReaderRenderTask();
    if (pdfReaderState.loadingTask && typeof pdfReaderState.loadingTask.destroy === 'function') {
        try {
            pdfReaderState.loadingTask.destroy();
        } catch (_err) {
            // Ignore loading task destroy errors.
        }
    }
    pdfReaderState.loadingTask = null;

    destroyPdfReaderDocument();
    pdfReaderState.currentPage = 1;
    pdfReaderState.pageCount = 0;
    if (!keepToc) pdfReaderState.tocEntries = [];

    const elements = getPdfReaderElements();
    if (elements) {
        if (elements.canvas) {
            elements.canvas.style.display = 'none';
            const ctx = elements.canvas.getContext('2d');
            if (ctx) {
                ctx.clearRect(0, 0, elements.canvas.width, elements.canvas.height);
            }
            elements.canvas.width = 0;
            elements.canvas.height = 0;
            elements.canvas.style.width = '';
            elements.canvas.style.height = '';
        }
        if (elements.empty) {
            elements.empty.style.display = '';
        }
    }

    updatePdfReaderPageControls();
    if (!keepStatus) setPdfReaderStatus('No document loaded');
    if (!keepToc) renderPdfReaderToc([], 'Open a PDF to view table of contents.');
}

function updatePdfReaderPageControls() {
    const elements = getPdfReaderElements();
    if (!elements) return;

    const hasDocument = !!pdfReaderState.pdfDoc && pdfReaderState.pageCount > 0;
    const pageCount = hasDocument ? pdfReaderState.pageCount : 0;
    const pageValue = hasDocument ? Math.min(Math.max(pdfReaderState.currentPage, 1), pageCount) : 1;

    if (elements.pageInput) {
        elements.pageInput.value = String(pageValue);
        elements.pageInput.max = String(Math.max(pageCount, 1));
        elements.pageInput.disabled = !hasDocument;
    }
    if (elements.pageCount) {
        elements.pageCount.textContent = '/ ' + String(pageCount);
    }
    if (elements.prevPage) {
        elements.prevPage.disabled = !hasDocument || pageValue <= 1;
    }
    if (elements.nextPage) {
        elements.nextPage.disabled = !hasDocument || pageValue >= pageCount;
    }
}

function updatePdfReaderTocSelection() {
    const entries = pdfReaderState.tocEntries;
    if (!Array.isArray(entries) || !entries.length) return;

    const current = Math.max(1, Number.parseInt(pdfReaderState.currentPage, 10) || 1);
    let activeIndex = -1;
    let bestPage = -1;

    entries.forEach((entry, idx) => {
        const page = Number.isFinite(entry.pageNumber) ? entry.pageNumber : NaN;
        if (Number.isFinite(page) && page <= current && page >= bestPage) {
            bestPage = page;
            activeIndex = idx;
        }
    });

    if (activeIndex < 0) {
        activeIndex = entries.findIndex((entry) => Number.isFinite(entry.pageNumber));
    }

    entries.forEach((entry, idx) => {
        if (!entry || !entry.element) return;
        entry.element.classList.toggle('active', idx === activeIndex);
    });
}

function ensurePdfJsLoaded() {
    if (window.pdfjsLib && typeof window.pdfjsLib.getDocument === 'function') {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_READER_WORKER_CDN_URL;
        return Promise.resolve(window.pdfjsLib);
    }

    if (pdfReaderLibraryPromise) {
        return pdfReaderLibraryPromise;
    }

    pdfReaderLibraryPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = PDF_READER_JS_CDN_URL;
        script.async = true;
        script.crossOrigin = 'anonymous';
        script.setAttribute('data-pdf-reader-lib', 'true');

        script.onload = () => {
            if (window.pdfjsLib && typeof window.pdfjsLib.getDocument === 'function') {
                window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_READER_WORKER_CDN_URL;
                resolve(window.pdfjsLib);
            } else {
                pdfReaderLibraryPromise = null;
                reject(new Error('PDF.js loaded but API is missing.'));
            }
        };

        script.onerror = () => {
            pdfReaderLibraryPromise = null;
            reject(new Error('Failed to load PDF.js library.'));
        };

        document.head.appendChild(script);
    });

    return pdfReaderLibraryPromise;
}

function normalizePdfReaderUrl(rawInput) {
    const input = (rawInput || '').toString().trim();
    if (!input) return '';
    if (/^javascript:/i.test(input)) return '';

    if (/^(blob:|data:application\/pdf)/i.test(input)) {
        return input;
    }

    const hasScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(input);
    let value = input;
    if (!hasScheme) {
        const isLocalHost = /^localhost(?::\d+)?(\/|$)/i.test(value);
        const isIpv4 = /^\d{1,3}(\.\d{1,3}){3}(?::\d+)?(\/|$)/.test(value);
        value = (isLocalHost || isIpv4 ? 'http://' : 'https://') + value;
    }

    try {
        return new URL(value).toString();
    } catch (_err) {
        return '';
    }
}

function ensurePdfReaderPanelOpen() {
    const panel = getPdfReaderPanel();
    if (!panel) return null;

    if (panel._minimizeState && panel._minimizeState.isMinimized) {
        const minimizeBtn = panel.querySelector('.btn-minimize');
        if (minimizeBtn) {
            minimizeBtn.click();
        }
    }

    const isHidden = panel.style.display === 'none' || window.getComputedStyle(panel).display === 'none';
    if (isHidden) {
        panel.classList.remove('minimized');
        showPanelDisplay(panel);
        if (typeof window.updateTaskbarEntry === 'function') {
            window.updateTaskbarEntry('pdfReaderPanel', false);
        }
    }

    if (typeof bringToFront === 'function') {
        bringToFront(panel);
    }

    updatePdfReaderServerButtonVisibility();
    return panel;
}

function getPdfReaderScale(page, stageWrap) {
    const viewportAtScale1 = page.getViewport({ scale: 1 });
    const stageWidth = stageWrap ? Math.max(260, stageWrap.clientWidth) : 900;
    const paddingAllowance = 36;
    const availableWidth = Math.max(180, stageWidth - paddingAllowance);
    const rawScale = availableWidth / Math.max(1, viewportAtScale1.width);
    return Math.max(PDF_READER_MIN_SCALE, Math.min(PDF_READER_MAX_SCALE, rawScale));
}

async function renderPdfReaderCurrentPage() {
    const elements = getPdfReaderElements();
    if (!elements || !elements.canvas || !pdfReaderState.pdfDoc) return false;

    const pageNumber = Math.max(1, Math.min(pdfReaderState.pageCount, pdfReaderState.currentPage));
    pdfReaderState.currentPage = pageNumber;

    cancelPdfReaderRenderTask();

    try {
        const page = await pdfReaderState.pdfDoc.getPage(pageNumber);
        if (!pdfReaderState.pdfDoc) return false;

        const scale = getPdfReaderScale(page, elements.stageWrap);
        const viewport = page.getViewport({ scale: scale });
        const canvas = elements.canvas;
        const context = canvas.getContext('2d', { alpha: false });
        if (!context) return false;

        const requestedScale = Math.max(1, window.devicePixelRatio || 1);
        const outputScale = window.VellumPiWindowPolicy && typeof window.VellumPiWindowPolicy.clampDevicePixelRatio === 'function'
            ? window.VellumPiWindowPolicy.clampDevicePixelRatio(requestedScale)
            : requestedScale;
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${Math.round(viewport.width)}px`;
        canvas.style.height = `${Math.round(viewport.height)}px`;

        context.setTransform(outputScale, 0, 0, outputScale, 0, 0);
        context.imageSmoothingEnabled = true;

        const renderTask = page.render({
            canvasContext: context,
            viewport: viewport
        });
        pdfReaderState.renderTask = renderTask;
        await renderTask.promise;

        if (pdfReaderState.renderTask === renderTask) {
            pdfReaderState.renderTask = null;
        }

        if (elements.empty) elements.empty.style.display = 'none';
        elements.canvas.style.display = 'block';

        updatePdfReaderPageControls();
        updatePdfReaderTocSelection();
        setPdfReaderStatus(`Page ${pageNumber} of ${pdfReaderState.pageCount}`);
        return true;
    } catch (err) {
        if (err && err.name === 'RenderingCancelledException') {
            return false;
        }
        setPdfReaderStatus('Render failed.');
        return false;
    }
}

function schedulePdfReaderRender() {
    if (!pdfReaderState.pdfDoc) return;
    if (pdfReaderResizeTimer) {
        clearTimeout(pdfReaderResizeTimer);
    }
    pdfReaderResizeTimer = setTimeout(() => {
        pdfReaderResizeTimer = null;
        renderPdfReaderCurrentPage();
    }, 120);
}

function resolvePdfReaderOutlinePath(itemTitle) {
    const value = (itemTitle || '').toString().trim();
    return value || 'Untitled';
}

async function resolvePdfReaderOutlinePage(pdfDoc, destination) {
    if (!pdfDoc || !destination) return null;
    try {
        let resolved = destination;
        if (typeof destination === 'string') {
            resolved = await pdfDoc.getDestination(destination);
        }
        if (!Array.isArray(resolved) || !resolved.length || !resolved[0]) return null;
        const pageIndex = await pdfDoc.getPageIndex(resolved[0]);
        if (!Number.isFinite(pageIndex)) return null;
        return pageIndex + 1;
    } catch (_err) {
        return null;
    }
}

async function flattenPdfReaderOutline(items, depth, output, pdfDoc) {
    if (!Array.isArray(items) || !items.length) return;
    for (const item of items) {
        if (!item) continue;
        const entry = {
            title: resolvePdfReaderOutlinePath(item.title),
            depth: Math.max(0, depth || 0),
            dest: item.dest || null,
            url: (item.url || '').toString().trim(),
            pageNumber: null,
            element: null
        };

        if (entry.dest) {
            entry.pageNumber = await resolvePdfReaderOutlinePage(pdfDoc, entry.dest);
        }
        output.push(entry);

        if (Array.isArray(item.items) && item.items.length) {
            await flattenPdfReaderOutline(item.items, entry.depth + 1, output, pdfDoc);
        }
    }
}

function renderPdfReaderToc(entries, emptyText = 'No table of contents in this document.') {
    const tocList = document.getElementById('pdfReaderTocList');
    if (!tocList) return;
    tocList.innerHTML = '';

    const normalizedEntries = Array.isArray(entries) ? entries : [];
    pdfReaderState.tocEntries = normalizedEntries;

    if (!normalizedEntries.length) {
        const empty = document.createElement('div');
        empty.className = 'pdf-reader-toc-empty';
        empty.textContent = emptyText;
        tocList.appendChild(empty);
        return;
    }

    normalizedEntries.forEach((entry) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'pdf-reader-toc-item';
        button.style.paddingLeft = `${8 + Math.min(8, entry.depth) * 14}px`;

        const text = document.createElement('span');
        text.className = 'pdf-reader-toc-text';
        text.textContent = entry.title || 'Untitled';
        button.appendChild(text);

        if (Number.isFinite(entry.pageNumber)) {
            const page = document.createElement('span');
            page.className = 'pdf-reader-toc-page';
            page.textContent = String(entry.pageNumber);
            button.appendChild(page);
        }

        button.addEventListener('click', async () => {
            if (Number.isFinite(entry.pageNumber)) {
                await jumpPdfReaderToPage(entry.pageNumber);
                return;
            }
            if (entry.dest && pdfReaderState.pdfDoc) {
                const resolvedPage = await resolvePdfReaderOutlinePage(pdfReaderState.pdfDoc, entry.dest);
                if (Number.isFinite(resolvedPage)) {
                    entry.pageNumber = resolvedPage;
                    await jumpPdfReaderToPage(resolvedPage);
                    return;
                }
            }
            if (entry.url) {
                try {
                    window.open(entry.url, '_blank', 'noopener');
                } catch (_err) {
                    // Ignore popup errors.
                }
            }
        });

        entry.element = button;
        tocList.appendChild(button);
    });

    updatePdfReaderTocSelection();
}

async function loadPdfReaderOutline() {
    if (!pdfReaderState.pdfDoc) {
        renderPdfReaderToc([]);
        return;
    }

    try {
        const outline = await pdfReaderState.pdfDoc.getOutline();
        const entries = [];
        await flattenPdfReaderOutline(outline || [], 0, entries, pdfReaderState.pdfDoc);
        renderPdfReaderToc(entries);
    } catch (_err) {
        renderPdfReaderToc([]);
    }
}

function recordPdfReaderRecentDocument(reference, sourceLabel = 'pdf-reader', meta = {}) {
    if (!reference) return;
    if (typeof window.recordRecentDocument === 'function') {
        window.recordRecentDocument(reference, Object.assign({}, meta || {}, {
            action: 'open',
            app: 'pdf',
            source: sourceLabel
        }));
        return;
    }
    if (typeof reference === 'string' && typeof window.recordRecentServerDocument === 'function') {
        window.recordRecentServerDocument(reference, {
            action: 'open',
            app: 'pdf',
            source: sourceLabel
        });
    }
}

async function loadPdfReaderDocument(source, options = {}) {
    if (!source) return false;

    ensurePdfReaderPanelOpen();
    setPdfReaderStatus('Loading PDF...');

    const opts = (options && typeof options === 'object') ? options : {};
    const displayName = (opts.displayName || 'document.pdf').toString();
    const serverPath = (opts.serverPath || '').toString().trim();
    const recentReference = opts.recentReference || '';

    clearPdfReaderDocumentState({ keepStatus: true });

    try {
        const pdfjsLib = await ensurePdfJsLoaded();
        const loadingTask = (typeof source === 'string')
            ? pdfjsLib.getDocument({ url: source, withCredentials: false })
            : pdfjsLib.getDocument({ data: source });

        pdfReaderState.loadingTask = loadingTask;
        const pdfDoc = await loadingTask.promise;
        if (pdfReaderState.loadingTask !== loadingTask) {
            try {
                pdfDoc.destroy();
            } catch (_err) {
                // Ignore stale load destroy errors.
            }
            return false;
        }
        pdfReaderState.loadingTask = null;

        pdfReaderState.pdfDoc = pdfDoc;
        pdfReaderState.pageCount = Math.max(0, Number.parseInt(pdfDoc.numPages, 10) || 0);
        pdfReaderState.currentPage = Math.max(1, Math.min(pdfReaderState.pageCount || 1, Number.parseInt(opts.page, 10) || 1));

        const elements = getPdfReaderElements();
        if (elements && elements.urlInput && opts.updateUrlInput !== false) {
            if (typeof source === 'string' && /^https?:/i.test(source)) {
                elements.urlInput.value = source;
            } else if (opts.urlValue) {
                elements.urlInput.value = opts.urlValue;
            }
        }

        updatePdfReaderPageControls();
        await renderPdfReaderCurrentPage();
        await loadPdfReaderOutline();

        const sourceLabel = (opts.sourceLabel || '').toString();
        const suffix = sourceLabel ? ` (${sourceLabel})` : '';
        setPdfReaderStatus(`Loaded: ${displayName}${suffix}`);

        if (recentReference) {
            recordPdfReaderRecentDocument(recentReference, opts.recentSource || 'pdf-reader');
        } else if (serverPath) {
            recordPdfReaderRecentDocument(serverPath, opts.recentSource || 'pdf-reader');
        }
        return true;
    } catch (err) {
        if (pdfReaderState.loadingTask) {
            pdfReaderState.loadingTask = null;
        }
        clearPdfReaderDocumentState({ keepStatus: true });
        setPdfReaderStatus('Failed to load PDF.');
        if (window.showExperienceNotification) {
            const msg = err && err.message ? err.message : 'Unable to load PDF.';
            window.showExperienceNotification('PDF load failed: ' + msg, '#f44336', 'white', 3200);
        }
        return false;
    }
}

async function jumpPdfReaderToPage(pageNumber) {
    if (!pdfReaderState.pdfDoc || !pdfReaderState.pageCount) return false;
    const target = Math.max(1, Math.min(pdfReaderState.pageCount, Number.parseInt(pageNumber, 10) || 1));
    pdfReaderState.currentPage = target;
    updatePdfReaderPageControls();
    return renderPdfReaderCurrentPage();
}

function goPdfReaderPrevPage() {
    if (!pdfReaderState.pdfDoc) return;
    jumpPdfReaderToPage(pdfReaderState.currentPage - 1);
}

function goPdfReaderNextPage() {
    if (!pdfReaderState.pdfDoc) return;
    jumpPdfReaderToPage(pdfReaderState.currentPage + 1);
}

function commitPdfReaderPageInput() {
    const pageInput = document.getElementById('pdfReaderPageInput');
    if (!pageInput) return;
    jumpPdfReaderToPage(pageInput.value);
}

async function openPdfReaderFromFile(file, displayName = '', options = {}) {
    if (!file) return false;
    try {
        let bytes = null;
        if (typeof file.arrayBuffer === 'function') {
            const buffer = await file.arrayBuffer();
            bytes = new Uint8Array(buffer);
        } else {
            const fallbackBytes = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => {
                    try {
                        resolve(new Uint8Array(reader.result));
                    } catch (err) {
                        reject(err);
                    }
                };
                reader.onerror = () => reject(new Error('Failed to read file.'));
                reader.readAsArrayBuffer(file);
            });
            bytes = fallbackBytes;
        }

        if (!bytes || !bytes.length) return false;
        const opts = (options && typeof options === 'object') ? options : {};
        return loadPdfReaderDocument(bytes, {
            displayName: displayName || file.name || 'local.pdf',
            sourceLabel: opts.sourceLabel || 'local',
            updateUrlInput: false,
            serverPath: String(opts.serverPath || '').trim(),
            recentSource: String(opts.recentSource || '').trim()
        });
    } catch (_err) {
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Failed to read local PDF file.', '#f44336', 'white', 2800);
        }
        return false;
    }
}

async function openPdfReaderFromVfsPicker() {
    if (typeof window.showVfsOpenDialog !== 'function') {
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Home browser not available.', '#FF9800', 'white', 2500);
        }
        return;
    }

    try {
        const result = await window.showVfsOpenDialog({ recentApp: 'pdf' });
        if (!result || !result.loaded || result.content == null) return;

        const cleanName = String(result.filename || result.path || 'document.pdf').trim() || 'document.pdf';
        const bytes = await convertBinaryContentToUint8Array(result.content);
        if (!bytes || !bytes.length) {
            throw new Error('Invalid PDF data received from Home.');
        }

        await loadPdfReaderDocument(bytes, {
            displayName: cleanName,
            sourceLabel: 'home',
            updateUrlInput: false,
            recentReference: getRecentStorageReferenceFromDialogResult(result),
            recentSource: 'pdf-reader'
        });
    } catch (err) {
        if (window.showExperienceNotification) {
            const msg = err && err.message ? err.message : 'Unable to open local PDF.';
            window.showExperienceNotification('PDF open failed: ' + msg, '#f44336', 'white', 3200);
        }
    }
}

function openPdfReaderFromUrlInput() {
    const urlInput = document.getElementById('pdfReaderUrlInput');
    if (!urlInput) return;
    const normalized = normalizePdfReaderUrl(urlInput.value);
    if (!normalized) {
        setPdfReaderStatus('Invalid URL.');
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Invalid PDF URL.', '#f44336', 'white', 2400);
        }
        return;
    }

    loadPdfReaderDocument(normalized, {
        displayName: normalized,
        sourceLabel: 'url',
        updateUrlInput: true
    });
}

async function openPdfReaderFromServerPicker() {
    if (typeof window.showServerOpenDialog !== 'function') {
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Server file browser not available.', '#FF9800', 'white', 2500);
        }
        return;
    }

    try {
        const result = await window.showServerOpenDialog({ rawBinary: true, recentApp: 'pdf' });
        if (!result || !result.loaded || !result.blob) return;

        const cleanName = (result.filename || 'document.pdf').toString();
        const bytes = new Uint8Array(await result.blob.arrayBuffer());
        if (!bytes || !bytes.length) {
            throw new Error('Invalid PDF data received from server.');
        }

        const serverPath = resolveMediaPlayerServerPathFromDialogResult(result);
        await loadPdfReaderDocument(bytes, {
            displayName: cleanName,
            sourceLabel: 'server',
            updateUrlInput: false,
            serverPath: serverPath,
            recentReference: getRecentStorageReferenceFromDialogResult(result) || serverPath,
            recentSource: 'pdf-reader'
        });
    } catch (err) {
        if (window.showExperienceNotification) {
            const msg = err && err.message ? err.message : 'Unable to open server PDF.';
            window.showExperienceNotification('PDF open failed: ' + msg, '#f44336', 'white', 3200);
        }
    }
}

function closePdfReaderPanel() {
    const panel = getPdfReaderPanel();
    if (!panel) return;
    closePdfReaderMenus(panel);

    if (typeof closePanel === 'function') {
        closePanel(panel);
    } else {
        panel.style.display = 'none';
        if (typeof window.removeTaskbarEntry === 'function') {
            window.removeTaskbarEntry('pdfReaderPanel');
        }
    }
}

function ensurePdfReaderReady() {
    const elements = getPdfReaderElements();
    if (!elements) return;
    updatePdfReaderServerButtonVisibility();
    updatePdfReaderPageControls();
    if (!pdfReaderState.pdfDoc) {
        setPdfReaderStatus('No document loaded');
        if (elements.empty) elements.empty.style.display = '';
        if (elements.canvas) elements.canvas.style.display = 'none';
        if (!pdfReaderState.tocEntries || !pdfReaderState.tocEntries.length) {
            renderPdfReaderToc([], 'Open a PDF to view table of contents.');
        }
        return;
    }
    schedulePdfReaderRender();
}

function togglePdfReaderPanel() {
    const panel = getPdfReaderPanel();
    if (!panel) return;

    if (panel.dataset.pdfReaderInitialized !== 'true') {
        initPdfReaderPanel();
    }

    if (panel._minimizeState && panel._minimizeState.isMinimized) {
        const minimizeBtn = panel.querySelector('.btn-minimize');
        if (minimizeBtn) {
            minimizeBtn.click();
            ensurePdfReaderReady();
            return;
        }
    }

    if (typeof window.smartTogglePanel === 'function') {
        const result = window.smartTogglePanel(panel, () => {
            ensurePdfReaderReady();
        }, null);
        if (result === 'brought-to-front') {
            ensurePdfReaderReady();
        }
        return;
    }

    const isVisible = window.getComputedStyle(panel).display !== 'none';
    if (isVisible) {
        closePdfReaderPanel();
        return;
    }

    showPanelDisplay(panel);
    ensurePdfReaderReady();
    if (typeof bringToFront === 'function') {
        bringToFront(panel);
    }
    if (typeof window.updateTaskbarEntry === 'function') {
        window.updateTaskbarEntry('pdfReaderPanel', false);
    }
}

function initPdfReaderPanel() {
    const panel = getPdfReaderPanel();
    const elements = getPdfReaderElements();
    if (!panel || !elements) return;
    if (panel.dataset.pdfReaderInitialized === 'true') return;
    panel.dataset.pdfReaderInitialized = 'true';

    if (!panel.style.width) panel.style.width = '1020px';
    if (!panel.style.height) panel.style.height = '700px';
    if (!panel.style.left) panel.style.left = '130px';
    if (!panel.style.top) panel.style.top = '92px';

    bindPdfReaderToggleButton();

    const openLocalBtn = document.getElementById('pdfReaderOpenLocal');
    const loadUrlMenuBtn = document.getElementById('pdfReaderLoadUrlMenu');
    const prevPageMenuBtn = document.getElementById('pdfReaderPrevPageMenu');
    const nextPageMenuBtn = document.getElementById('pdfReaderNextPageMenu');
    const closeMenuBtn = document.getElementById('pdfReaderCloseMenu');
    const toggleTocBtn = document.getElementById('pdfReaderToggleToc');
    const loadUrlBtn = document.getElementById('pdfReaderLoadUrl');
    const clearBtn = document.getElementById('pdfReaderClear');
    const closeBtn = document.getElementById('closePdfReader');

    if (openLocalBtn && elements.fileInput) {
        openLocalBtn.addEventListener('click', () => {
            openPdfReaderFromPanelPicker();
        });
    }

    if (elements.fileInput) {
        elements.fileInput.addEventListener('change', () => {
            const file = elements.fileInput.files && elements.fileInput.files[0] ? elements.fileInput.files[0] : null;
            if (file) openPdfReaderFromFile(file, file.name || '', { sourceLabel: 'local' });
            elements.fileInput.value = '';
        });
    }

    if (loadUrlMenuBtn) {
        loadUrlMenuBtn.addEventListener('click', () => {
            openPdfReaderFromUrlInput();
        });
    }

    if (toggleTocBtn) {
        toggleTocBtn.addEventListener('click', () => {
            togglePdfReaderTocVisibility();
        });
    }

    if (prevPageMenuBtn) {
        prevPageMenuBtn.addEventListener('click', () => {
            goPdfReaderPrevPage();
        });
    }

    if (nextPageMenuBtn) {
        nextPageMenuBtn.addEventListener('click', () => {
            goPdfReaderNextPage();
        });
    }

    if (loadUrlBtn) {
        loadUrlBtn.addEventListener('click', () => {
            openPdfReaderFromUrlInput();
        });
    }

    if (elements.urlInput) {
        elements.urlInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                openPdfReaderFromUrlInput();
            }
        });
    }

    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            clearPdfReaderDocumentState();
        });
    }

    if (closeMenuBtn) {
        closeMenuBtn.addEventListener('click', () => {
            closePdfReaderPanel();
        });
    }

    if (elements.prevPage) {
        elements.prevPage.addEventListener('click', () => {
            goPdfReaderPrevPage();
        });
    }

    if (elements.nextPage) {
        elements.nextPage.addEventListener('click', () => {
            goPdfReaderNextPage();
        });
    }

    if (elements.pageInput) {
        elements.pageInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                commitPdfReaderPageInput();
            }
        });
        elements.pageInput.addEventListener('blur', () => {
            commitPdfReaderPageInput();
        });
    }

    if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            closePdfReaderPanel();
        });
    }

    const menuButtons = panel.querySelectorAll('.pdf-reader-menu-btn');
    menuButtons.forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const menuItem = btn.closest('.pdf-reader-menu-item');
            if (!menuItem) return;
            const wasActive = menuItem.classList.contains('active');
            closePdfReaderMenus(panel);
            if (!wasActive) {
                menuItem.classList.add('active');
            }
        });
    });

    const menuOptions = panel.querySelectorAll('.pdf-reader-menu-option');
    menuOptions.forEach((option) => {
        option.addEventListener('click', () => {
            closePdfReaderMenus(panel);
        });
    });

    if (panel.dataset.pdfReaderMenuCloseBound !== 'true') {
        panel.dataset.pdfReaderMenuCloseBound = 'true';
        document.addEventListener('click', (e) => {
            const currentPanel = getPdfReaderPanel();
            if (!currentPanel) return;
            if (!e.target.closest('.pdf-reader-menu-item')) {
                closePdfReaderMenus(currentPanel);
            }
        });
    }

    if (!pdfReaderState.resizeObserver && typeof ResizeObserver === 'function' && elements.stageWrap) {
        pdfReaderState.resizeObserver = new ResizeObserver(() => {
            const currentPanel = getPdfReaderPanel();
            if (!currentPanel) return;
            const isHidden = currentPanel.style.display === 'none' || window.getComputedStyle(currentPanel).display === 'none';
            if (!isHidden) {
                schedulePdfReaderRender();
            }
        });
        pdfReaderState.resizeObserver.observe(elements.stageWrap);
    }

    window.addEventListener('loginStateChanged', updatePdfReaderServerButtonVisibility);
    updatePdfReaderServerButtonVisibility();
    applyPdfReaderTocVisibility(getPdfReaderTocHiddenPreference(), {
        persist: false,
        scheduleRender: false
    });
    renderPdfReaderToc([], 'Open a PDF to view table of contents.');
    updatePdfReaderPageControls();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        setTimeout(initPdfReaderPanel, 430);
    });
} else {
    setTimeout(initPdfReaderPanel, 430);
}

function openPdfReaderUrl(input) {
    initPdfReaderPanel();
    const normalized = normalizePdfReaderUrl(input);
    if (!normalized) return false;
    return loadPdfReaderDocument(normalized, {
        displayName: normalized,
        sourceLabel: 'url',
        updateUrlInput: true
    });
}

function openPdfReaderFromBase64(base64Content, fileName, options = {}) {
    if (!base64Content) return false;
    const bytes = base64ToUint8Array(base64Content);
    if (!bytes || !bytes.length) return false;
    const opts = (options && typeof options === 'object') ? options : {};
    return loadPdfReaderDocument(bytes, {
        displayName: fileName || 'server-document.pdf',
        sourceLabel: opts.sourceLabel || 'server',
        serverPath: (opts.serverPath || '').toString().trim(),
        recentSource: opts.recentSource || 'pdf-reader',
        updateUrlInput: false
    });
}

window.VellumLazyFeatures.register('pdf', {
    togglePdfReaderPanel: togglePdfReaderPanel,
    openPdfReaderFromFile: openPdfReaderFromFile,
    openPdfReaderUrl: openPdfReaderUrl,
    openPdfReaderFromBase64: openPdfReaderFromBase64
});
