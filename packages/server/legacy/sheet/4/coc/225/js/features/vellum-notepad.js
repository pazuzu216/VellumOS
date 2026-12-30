// ============================================
// NOTEPAD FUNCTIONALITY - MULTI-INSTANCE SUPPORT
// ============================================

const NOTEPAD_STORAGE_KEY = 'coc_notepad_content';
const NOTEPAD_SETTINGS_KEY = 'coc_notepad_settings';
const NOTEPAD_INSTANCES_KEY = 'coc_notepad_instances';

// Track all notepad instances
let notepadInstanceCounter = 0;
const notepadInstances = new Map(); // Map of instanceId -> { currentFile, modified, content }

// Legacy single-instance variables (for backwards compatibility with first instance)
let notepadCurrentFile = null;
let notepadModified = false;

/**
 * Get notepad instance state
 */
function getNotepadInstance(instanceId) {
    return notepadInstances.get(instanceId) || { currentFile: null, modified: false, content: '' };
}

/**
 * Set notepad instance state
 */
function setNotepadInstance(instanceId, state) {
    notepadInstances.set(instanceId, { ...getNotepadInstance(instanceId), ...state });
}

/**
 * Create a new notepad instance
 */
function createNotepadInstance() {
    notepadInstanceCounter++;
    const instanceId = `notepad_${notepadInstanceCounter}`;
    const panelId = `notepadPanel_${notepadInstanceCounter}`;

    // Initialize instance state
    notepadInstances.set(instanceId, {
        currentFile: null,
        modified: false,
        content: ''
    });

    // Get the template notepad panel
    const template = document.getElementById('notepadPanel');
    if (!template) return null;

    // Clone the template
    const panel = template.cloneNode(true);
    panel.id = panelId;
    panel.setAttribute('data-instance-id', instanceId);
    panel.style.display = 'flex';
    panel.classList.add('open');

    // Offset position from previous instances (cascade effect)
    const baseLeft = 100;
    const baseTop = 100;
    const offsetStep = 30;
    // Use modulo to wrap around after 10 instances to prevent going off-screen
    const offsetMultiplier = (notepadInstanceCounter - 1) % 10;
    panel.style.left = (baseLeft + offsetMultiplier * offsetStep) + 'px';
    panel.style.top = (baseTop + offsetMultiplier * offsetStep) + 'px';

    // Update all IDs within the panel to be unique
    const elementsWithId = panel.querySelectorAll('[id]');
    elementsWithId.forEach(el => {
        const oldId = el.id;
        el.id = `${oldId}_${notepadInstanceCounter}`;
        el.setAttribute('data-original-id', oldId);
    });

    // Update header title
    const header = panel.querySelector('.notepad-header h3');
    if (header) {
        header.innerHTML = `${renderIcon('notepad', 'app-icon panel-title-icon')} Untitled - Notepad`;
    }

    // Clear textarea content
    const textarea = panel.querySelector('.notepad-textarea');
    if (textarea) {
        textarea.value = '';
        textarea.placeholder = 'Start typing...';
    }

    // Add to DOM
    document.body.appendChild(panel);

    // Setup event listeners for this instance
    setupNotepadInstanceEvents(panel, instanceId);

    // Make panel draggable and resizable - pass panel ID string, not element
    if (typeof makePanelDraggable === 'function') {
        makePanelDraggable(panelId, '.notepad-header');
    }
    if (typeof makeResizable === 'function') {
        makeResizable(panelId);
    }
    if (typeof setupPanelControls === 'function') {
        setupPanelControls(panelId, '.notepad-content');
    }

    // Bring to front
    if (typeof bringToFront === 'function') {
        bringToFront(panel);
    }

    // Create taskbar entry - show 'Notepad' for new untitled notepads
    createNotepadTaskbarEntry(panelId, instanceId, null);

    // Focus textarea
    if (textarea) {
        setTimeout(() => textarea.focus(), 100);
    }

    return { panel, instanceId, panelId };
}

/**
 * Create taskbar entry for notepad instance
 */
function createNotepadTaskbarEntry(panelId, instanceId, fileName) {
    const taskbar = document.getElementById('taskbar');
    if (!taskbar) return;

    // Check if entry already exists
    let entry = taskbar.querySelector(`[data-panel-id="${panelId}"]`);

    if (!entry) {
        entry = document.createElement('div');
        entry.className = 'taskbar-entry';
        entry.setAttribute('data-panel-id', panelId);
        entry.setAttribute('data-instance-id', instanceId);

        entry.addEventListener('click', handleTaskbarEntryClick);

        // Right click context menu - reads current filename from data attribute
        entry.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            const currentFileName = entry.getAttribute('data-filename') || null;
            showNotepadTaskbarContextMenu(e, panelId, instanceId, currentFileName);
        });

        taskbar.appendChild(entry);

        // Update row visibility after adding entry
        if (typeof updateTaskbarRows === 'function') {
            setTimeout(updateTaskbarRows, 10);
        }
    }

    // Set initial content
    const displayName = fileName || 'Notepad';
    setTaskbarEntryContent(entry, 'notepad', displayName);
    entry.setAttribute('data-filename', fileName || '');
    applyTaskbarEntryPresentation(entry);
}

/**
 * Show context menu for notepad taskbar entry
 */
function showNotepadTaskbarContextMenu(e, panelId, instanceId, fileName) {
    // Remove any existing context menu
    const existingMenu = document.querySelector('.taskbar-context-menu');
    if (existingMenu) {
        existingMenu.remove();
    }

    const panel = document.getElementById(panelId);
    const isMinimized = panel && panel._minimizeState && panel._minimizeState.isMinimized;

    const menu = document.createElement('div');
    menu.className = 'taskbar-context-menu';
    menu.innerHTML = `
        <div class="taskbar-menu-header">${renderIcon('notepad', 'app-icon taskbar-icon')} ${fileName || 'Notepad'}</div>
        <div class="taskbar-menu-item" data-action="restore">${isMinimized ? 'Restore' : 'Minimize'}</div>
        <div class="taskbar-menu-separator"></div>
        <div class="taskbar-menu-item taskbar-menu-danger" data-action="close">Close</div>
    `;

    menu.style.position = 'fixed';
    menu.style.zIndex = '999999';

    document.body.appendChild(menu);
    positionTaskbarMenu(menu, e);

    // Handle menu clicks
    menu.addEventListener('click', (menuEvent) => {
        const action = menuEvent.target.getAttribute('data-action');
        if (!action) return;

        if (action === 'restore') {
            const minimizeBtn = panel?.querySelector('.btn-minimize');
            if (minimizeBtn) minimizeBtn.click();
        } else if (action === 'close') {
            closeNotepadInstance(panel, instanceId);
        }

        menu.remove();
    });

    // Close menu when clicking outside
    setTimeout(() => {
        document.addEventListener('click', function closeMenu(evt) {
            if (!menu.contains(evt.target)) {
                menu.remove();
                document.removeEventListener('click', closeMenu);
            }
        });
    }, 10);
}

/**
 * Update taskbar entry filename for notepad instance
 */
function updateNotepadTaskbarEntry(panelId, fileName) {
    const taskbar = document.getElementById('taskbar');
    if (!taskbar) return;

    // Find entry by data attribute
    const entry = taskbar.querySelector(`[data-panel-id="${panelId}"]`);
    if (!entry) return;

    const displayName = fileName || 'Notepad';

    // Find or create the title span
    let titleSpan = entry.querySelector('.taskbar-entry-title');
    if (titleSpan) {
        titleSpan.textContent = displayName;
        entry.setAttribute('data-taskbar-title', displayName);
        entry.title = displayName;
    } else {
        // Rebuild if structure is wrong
        setTaskbarEntryContent(entry, 'notepad', displayName);
    }
    applyTaskbarEntryPresentation(entry);

    // Also store the filename on the entry for reference
    entry.setAttribute('data-filename', fileName || '');
}

/**
 * Remove taskbar entry for notepad instance
 */
function removeNotepadTaskbarEntry(panelId) {
    const taskbar = document.getElementById('taskbar');
    if (!taskbar) return;

    const entry = taskbar.querySelector(`[data-panel-id="${panelId}"]`);
    if (entry) {
        entry.remove();
        // Update row visibility after removing entry
        if (typeof updateTaskbarRows === 'function') {
            setTimeout(updateTaskbarRows, 10);
        }
    }
}

/**
 * Setup event listeners for a notepad instance
 */
function setupNotepadInstanceEvents(panel, instanceId) {
    const panelId = panel.id;

    // Get elements using data-original-id
    const getElement = (originalId) => panel.querySelector(`[data-original-id="${originalId}"]`);

    const textarea = getElement('notepadTextarea');
    const fileInput = getElement('notepadFileInput');
    const closeBtn = getElement('closeNotepad');
    const minimizeBtn = getElement('minimizeNotepad');
    const maximizeBtn = getElement('maximizeNotepad');

    // Textarea events
    if (textarea) {
        textarea.addEventListener('click', () => updateNotepadPositionInstance(panel));
        textarea.addEventListener('keyup', () => updateNotepadPositionInstance(panel));
        textarea.addEventListener('input', () => {
            setNotepadInstance(instanceId, { modified: true });
            updateNotepadTitleInstance(panel, instanceId);
            saveNotepadInstanceContent(instanceId, textarea.value);
        });
        textarea.addEventListener('keydown', (e) => handleNotepadKeyboardInstance(e, panel, instanceId));
    }

    // File input
    if (fileInput) {
        fileInput.addEventListener('change', (e) => handleNotepadFileOpenInstance(e, panel, instanceId));
    }

    // Close button
    if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            closeNotepadInstance(panel, instanceId);
        });
    }

    // Setup menu buttons
    setupNotepadMenusInstance(panel, instanceId);

    // Close menus when clicking outside
    panel.addEventListener('click', (e) => {
        if (!e.target.closest('.notepad-menu-item')) {
            closeNotepadMenusInstance(panel);
        }
    });
}

/**
 * Setup notepad menu interactions for instance
 */
function setupNotepadMenusInstance(panel, instanceId) {
    const getElement = (originalId) => panel.querySelector(`[data-original-id="${originalId}"]`);

    // File menu
    const newBtn = getElement('notepadNew');
    const openBtn = getElement('notepadOpen');
    const saveBtn = getElement('notepadSave');
    const saveAsBtn = getElement('notepadSaveAs');
    const exitBtn = getElement('notepadExit');

    if (newBtn) newBtn.addEventListener('click', () => notepadNewInstance(panel, instanceId));
    if (openBtn) openBtn.addEventListener('click', () => notepadOpenInstance(panel, instanceId));
    if (saveBtn) saveBtn.addEventListener('click', () => notepadSaveInstance(panel, instanceId));
    if (saveAsBtn) saveAsBtn.addEventListener('click', () => notepadSaveAsInstance(panel, instanceId));
    if (exitBtn) exitBtn.addEventListener('click', () => closeNotepadInstance(panel, instanceId));

    // Edit menu
    const undoBtn = getElement('notepadUndo');
    const cutBtn = getElement('notepadCut');
    const copyBtn = getElement('notepadCopy');
    const pasteBtn = getElement('notepadPaste');
    const deleteBtn = getElement('notepadDelete');
    const selectAllBtn = getElement('notepadSelectAll');
    const dateTimeBtn = getElement('notepadDateTime');

    if (undoBtn) undoBtn.addEventListener('click', () => notepadUndoInstance(panel));
    if (cutBtn) cutBtn.addEventListener('click', () => notepadCutInstance(panel));
    if (copyBtn) copyBtn.addEventListener('click', () => notepadCopyInstance(panel));
    if (pasteBtn) pasteBtn.addEventListener('click', () => notepadPasteInstance(panel, instanceId));
    if (deleteBtn) deleteBtn.addEventListener('click', () => notepadDeleteInstance(panel));
    if (selectAllBtn) selectAllBtn.addEventListener('click', () => notepadSelectAllInstance(panel));
    if (dateTimeBtn) dateTimeBtn.addEventListener('click', () => notepadInsertDateTimeInstance(panel, instanceId));

    // Format menu
    const wordWrapBtn = getElement('notepadWordWrap');
    const fontBtn = getElement('notepadFont');

    if (wordWrapBtn) wordWrapBtn.addEventListener('click', () => notepadToggleWordWrapInstance(panel));
    if (fontBtn) fontBtn.addEventListener('click', () => notepadShowFontDialogInstance(panel));

    // Help menu
    const aboutBtn = getElement('notepadAbout');
    if (aboutBtn) aboutBtn.addEventListener('click', () => notepadShowAbout());

    // Toggle menus on button click
    const menuBtns = panel.querySelectorAll('.notepad-menu-btn');
    menuBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const menuItem = btn.closest('.notepad-menu-item');
            const wasActive = menuItem.classList.contains('active');
            closeNotepadMenusInstance(panel);
            if (!wasActive) {
                menuItem.classList.add('active');
            }
        });
    });
}

/**
 * Close notepad instance
 */
function closeNotepadInstance(panel, instanceId) {
    const state = getNotepadInstance(instanceId);

    if (state.modified) {
        if (!confirm('Do you want to save changes to ' + (state.currentFile || 'Untitled') + '?')) {
            // User chose not to save, continue closing
        }
    }

    // Remove from DOM
    disposeVellumPanelLifecycle(panel, 'notepad-closed');
    panel.remove();

    // Remove taskbar entry
    removeNotepadTaskbarEntry(panel.id);

    // Remove from instances map
    notepadInstances.delete(instanceId);

    // Save remaining instances to localStorage
    saveAllNotepadInstances();
}

/**
 * Save all notepad instances to localStorage
 */
function saveAllNotepadInstances() {
    const instancesData = [];

    notepadInstances.forEach((state, instanceId) => {
        // Get the panel to retrieve position
        const panelId = instanceId.replace('notepad_', 'notepadPanel_');
        const panel = document.getElementById(panelId);

        if (panel) {
            instancesData.push({
                instanceId: instanceId,
                content: state.content || '',
                currentFile: state.currentFile,
                modified: state.modified,
                fontFamily: state.fontFamily || null,
                fontSize: state.fontSize || null,
                position: {
                    left: panel.style.left,
                    top: panel.style.top,
                    width: panel.style.width,
                    height: panel.style.height
                }
            });
        }
    });

    appStorage.setItem(NOTEPAD_INSTANCES_KEY, JSON.stringify({
        instances: instancesData,
        counter: notepadInstanceCounter,
        timestamp: Date.now()
    }));
}

/**
 * Restore notepad instances from localStorage
 */
function restoreNotepadInstances() {
    const saved = appStorage.getItem(NOTEPAD_INSTANCES_KEY);
    if (!saved) return;

    try {
        const data = JSON.parse(saved);
        if (!data.instances || data.instances.length === 0) return;

        // Restore counter
        notepadInstanceCounter = data.counter || 0;

        // Recreate each instance
        data.instances.forEach(instanceData => {
            // Extract instance number from instanceId
            const match = instanceData.instanceId.match(/notepad_(\d+)/);
            if (!match) return;

            const instanceNum = parseInt(match[1]);
            const instanceId = `notepad_${instanceNum}`;
            const panelId = `notepadPanel_${instanceNum}`;

            // Initialize instance state
            notepadInstances.set(instanceId, {
                currentFile: instanceData.currentFile,
                modified: instanceData.modified || false,
                content: instanceData.content || '',
                fontFamily: instanceData.fontFamily || null,
                fontSize: instanceData.fontSize || null
            });

            // Get the template notepad panel
            const template = document.getElementById('notepadPanel');
            if (!template) return;

            // Clone the template
            const panel = template.cloneNode(true);
            panel.id = panelId;
            panel.setAttribute('data-instance-id', instanceId);
            panel.style.display = 'flex';
            panel.classList.add('open');

            // Restore position (with defaults if not saved)
            if (instanceData.position && instanceData.position.left) {
                panel.style.left = instanceData.position.left;
            } else {
                panel.style.left = (100 + ((instanceNum - 1) % 10) * 30) + 'px';
            }
            if (instanceData.position && instanceData.position.top) {
                panel.style.top = instanceData.position.top;
            } else {
                panel.style.top = (100 + ((instanceNum - 1) % 10) * 30) + 'px';
            }
            if (instanceData.position && instanceData.position.width) {
                panel.style.width = instanceData.position.width;
            }
            if (instanceData.position && instanceData.position.height) {
                panel.style.height = instanceData.position.height;
            }

            // Update all IDs within the panel to be unique
            const elementsWithId = panel.querySelectorAll('[id]');
            elementsWithId.forEach(el => {
                const oldId = el.id;
                el.id = `${oldId}_${instanceNum}`;
                el.setAttribute('data-original-id', oldId);
            });

            // Store filename on panel
            const fileName = instanceData.currentFile || null;
            panel.setAttribute('data-current-file', fileName || '');

            // Update header title (modified marker before filename)
            const header = panel.querySelector('.notepad-header h3');
            if (header) {
                const displayName = fileName || 'Untitled';
                const modifiedMarker = instanceData.modified ? '*' : '';
                header.innerHTML = `${renderIcon('notepad', 'app-icon panel-title-icon')} ${modifiedMarker}${escapeAppText(displayName)} - Notepad`;
            }

            // Restore textarea content and font
            const textarea = panel.querySelector('.notepad-textarea');
            if (textarea) {
                textarea.value = instanceData.content || '';
                if (instanceData.fontFamily) {
                    textarea.style.fontFamily = instanceData.fontFamily;
                }
                if (instanceData.fontSize) {
                    textarea.style.fontSize = instanceData.fontSize + 'px';
                }
            }

            // Add to DOM
            document.body.appendChild(panel);

            // Setup event listeners for this instance
            setupNotepadInstanceEvents(panel, instanceId);

            // Make panel draggable and resizable
            if (typeof makePanelDraggable === 'function') {
                makePanelDraggable(panelId, '.notepad-header');
            }
            if (typeof makeResizable === 'function') {
                makeResizable(panelId);
            }
            if (typeof setupPanelControls === 'function') {
                setupPanelControls(panelId, '.notepad-content');
            }

            // Create taskbar entry
            createNotepadTaskbarEntry(panelId, instanceId, instanceData.currentFile);
        });

    } catch (e) {
        console.error('Error restoring notepad instances:', e);
    }
}

/**
 * Close all notepad menus for instance
 */
function closeNotepadMenusInstance(panel) {
    const menuItems = panel.querySelectorAll('.notepad-menu-item');
    menuItems.forEach(item => item.classList.remove('active'));
}

/**
 * Update notepad title for instance
 */
function updateNotepadTitleInstance(panel, instanceId) {
    const header = panel.querySelector('.notepad-header h3');
    if (!header) return;

    const state = getNotepadInstance(instanceId);

    // Get filename from state, or fall back to panel attribute
    let fileName = state.currentFile;
    if (!fileName) {
        fileName = panel.getAttribute('data-current-file') || null;
        // If we found it on the panel, update the state too
        if (fileName) {
            notepadInstances.set(instanceId, { ...state, currentFile: fileName });
        }
    }

    const displayName = fileName || 'Untitled';
    const modifiedMark = state.modified ? '*' : '';
    header.innerHTML = `${renderIcon('notepad', 'app-icon panel-title-icon')} ${modifiedMark}${escapeAppText(displayName)} - Notepad`;

    // Always store filename on panel for reference (primary source of truth)
    if (fileName) {
        panel.setAttribute('data-current-file', fileName);
    }

    // Update taskbar with filename
    updateNotepadTaskbarEntry(panel.id, fileName);
}

/**
 * Update cursor position for instance
 */
function updateNotepadPositionInstance(panel) {
    const textarea = panel.querySelector('.notepad-textarea');
    const positionSpan = panel.querySelector('[data-original-id="notepadPosition"]');
    if (!textarea || !positionSpan) return;

    const text = textarea.value.substring(0, textarea.selectionStart);
    const lines = text.split('\n');
    const line = lines.length;
    const col = lines[lines.length - 1].length + 1;

    positionSpan.textContent = `Ln ${line}, Col ${col}`;
}

/**
 * Update status for instance
 */
function updateNotepadStatusInstance(panel, message) {
    const statusSpan = panel.querySelector('[data-original-id="notepadStatus"]');
    if (statusSpan) {
        statusSpan.textContent = message;
    }
}

/**
 * Save notepad instance content
 */
function saveNotepadInstanceContent(instanceId, content) {
    setNotepadInstance(instanceId, { content: content });

    // Save all instances to localStorage for persistence
    saveAllNotepadInstances();
}

// === INSTANCE FILE OPERATIONS ===

function notepadNewInstance(panel, instanceId) {
    closeNotepadMenusInstance(panel);

    const state = getNotepadInstance(instanceId);
    if (state.modified) {
        if (!confirm('Do you want to save changes to ' + (state.currentFile || 'Untitled') + '?')) {
            // Continue without saving
        }
    }

    const textarea = panel.querySelector('.notepad-textarea');
    if (textarea) {
        textarea.value = '';
    }

    // Clear filename from panel (primary source of truth)
    panel.removeAttribute('data-current-file');

    setNotepadInstance(instanceId, { currentFile: null, modified: false, content: '' });
    updateNotepadTitleInstance(panel, instanceId);
    updateNotepadPositionInstance(panel);
    updateNotepadStatusInstance(panel, 'New file created');

    // Update taskbar to show 'Notepad' again
    updateNotepadTaskbarEntry(panel.id, null);

    // Save all instances to localStorage
    saveAllNotepadInstances();
}

async function notepadOpenInstance(panel, instanceId) {
    closeNotepadMenusInstance(panel);
    if (typeof window.showStorageDialog === 'function') {
        var storageResult = await window.showStorageDialog({
            mode: 'open',
            title: 'Open Text File',
            message: 'Choose where to open the text file from.',
            fileDescription: 'Open a text file from your computer',
            homeDescription: 'Browse your Vellum OS home storage',
            serverDescription: 'Browse your server storage',
            recentApp: 'notepad'
        });
        if (!storageResult || !storageResult.loaded || storageResult.content == null) return;
        var sourceInfo = null;
        if (storageResult.source === 'server') {
            sourceInfo = {
                destination: 'server',
                serverPath: getStorageDialogBackendPath(storageResult),
                canonicalPath: storageResult.canonicalPath || ''
            };
        } else if (storageResult.source === 'home') {
            sourceInfo = {
                destination: 'home',
                vfsPath: getStorageDialogBackendPath(storageResult),
                canonicalPath: storageResult.canonicalPath || ''
            };
        }
        notepadApplyOpenedContent(
            panel,
            instanceId,
            String(storageResult.content),
            storageResult.filename || 'untitled.txt',
            sourceInfo
        );
        return;
    }
    var source = await notepadAskSource();
    if (!source) return;
    if (source === 'server' && typeof window.showServerOpenDialog === 'function') {
        var result = await window.showServerOpenDialog({ recentApp: 'notepad' });
        if (result.loaded && result.content != null) {
            notepadApplyOpenedContent(panel, instanceId, result.content, result.filename,
                { destination: 'server', serverPath: result.path });
        }
    } else if ((source === 'vfs' || source === 'home') && typeof window.showVfsOpenDialog === 'function') {
        var vfsResult = await window.showVfsOpenDialog({ recentApp: 'notepad' });
        if (vfsResult.loaded && vfsResult.content != null) {
            notepadApplyOpenedContent(panel, instanceId, String(vfsResult.content), vfsResult.filename,
                { destination: 'vfs', vfsPath: vfsResult.path });
        }
    } else {
        var fileInput = panel.querySelector('[data-original-id="notepadFileInput"]');
        if (fileInput) fileInput.click();
    }
}

function handleNotepadFileOpenInstance(e, panel, instanceId) {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
        notepadApplyOpenedContent(panel, instanceId, event.target.result, file.name);
    };
    reader.onerror = () => {
        updateNotepadStatusInstance(panel, 'Error reading file');
    };
    reader.readAsText(file);
    e.target.value = '';
}

function notepadApplyOpenedContent(panel, instanceId, content, filename, sourceInfo) {
    var textarea = panel.querySelector('.notepad-textarea');
    if (textarea) textarea.value = content;
    panel.setAttribute('data-current-file', filename);
    setNotepadInstance(instanceId, { currentFile: filename, modified: false, content: content });
    updateNotepadTitleInstance(panel, instanceId);
    updateNotepadPositionInstance(panel);
    updateNotepadStatusInstance(panel, 'Opened: ' + filename);
    updateNotepadTaskbarEntry(panel.id, filename);
    saveAllNotepadInstances();
    // Set save target from source so File→Save goes back to the same location
    panel._notepadLastSave = normalizeStorageSaveTarget(sourceInfo);
}

function applyNotepadSavedResult(panel, instanceId, content, result, statusPrefix) {
    if (!result || !result.saved) return false;
    var savedName = String(result.filename || '').trim();
    if (!savedName) {
        var pathSource = String(result.displayPath || result.path || '').trim();
        savedName = pathSource.split('/').pop() || pathSource || 'file';
    }
    panel.setAttribute('data-current-file', savedName);
    setNotepadInstance(instanceId, { currentFile: savedName, modified: false, content: content });
    updateNotepadTitleInstance(panel, instanceId);
    updateNotepadStatusInstance(panel, statusPrefix + savedName);
    updateNotepadTaskbarEntry(panel.id, savedName);
    saveAllNotepadInstances();

    panel._notepadLastSave = normalizeStorageSaveTarget(
        result.destination === 'server'
            ? { destination: 'server', serverPath: getStorageDialogBackendPath(result), canonicalPath: result.canonicalPath || '' }
            : (result.destination === 'home'
                ? { destination: 'home', vfsPath: getStorageDialogBackendPath(result), canonicalPath: result.canonicalPath || '' }
                : { destination: 'file', downloadFilename: savedName })
    );
    return true;
}

async function notepadSaveViaStorageDialog(panel, instanceId, defaultFilename) {
    var textarea = panel.querySelector('.notepad-textarea');
    if (!textarea) return false;
    var content = textarea.value;
    var result = await window.showStorageDialog({
        mode: 'save',
        title: 'Save Text File',
        message: 'Choose where to save the text file.',
        defaultFilename: defaultFilename,
        content: content,
        rawText: true,
        mimeType: 'text/plain',
        recentApp: 'notepad',
        allowDownload: true,
        allowHome: true,
        allowServer: true
    });
    if (!result || !result.saved) return false;
    var statusPrefix = 'Saved: ';
    if (result.destination === 'home') statusPrefix = 'Saved to Home: ';
    else if (result.destination === 'server') statusPrefix = 'Saved to Server: ';
    else if (result.destination === 'download') statusPrefix = 'Saved to This Device: ';
    return applyNotepadSavedResult(panel, instanceId, content, result, statusPrefix);
}

async function notepadSaveInstance(panel, instanceId) {
    try {
        closeNotepadMenusInstance(panel);

        // Quick-save if we have a previous save
        if (panel._notepadLastSave) {
            await notepadQuickSave(panel, instanceId);
            return;
        }

        var state = getNotepadInstance(instanceId);
        if (!state.currentFile) {
            await notepadSaveAsInstance(panel, instanceId);
            return;
        }
        if (typeof window.showStorageDialog === 'function') {
            await notepadSaveViaStorageDialog(panel, instanceId, state.currentFile);
            return;
        }

        // First save — ask destination
        var dest = await notepadAskDestination();
        if (!dest) return;

        if (dest === 'server' && typeof window.showServerSaveDialog === 'function') {
            await notepadServerSave(panel, instanceId, state.currentFile);
        } else if ((dest === 'vfs' || dest === 'home') && typeof window.showVfsSaveDialog === 'function') {
            await notepadVfsSave(panel, instanceId, state.currentFile);
        } else {
            downloadNotepadFileInstance(panel, instanceId, state.currentFile);
        }
    } catch (err) {
        updateNotepadStatusInstance(panel, 'Save error: ' + err.message);
        if (typeof window.showExperienceNotification === 'function') {
            window.showExperienceNotification('Save error: ' + err.message, '#f44336', 'white', 3000);
        }
    }
}

async function notepadSaveAsInstance(panel, instanceId) {
    closeNotepadMenusInstance(panel);
    if (typeof window.showStorageDialog === 'function') {
        var stateViaStorage = getNotepadInstance(instanceId);
        var currentNameViaStorage = stateViaStorage.currentFile || 'untitled.txt';
        await notepadSaveViaStorageDialog(panel, instanceId, currentNameViaStorage);
        return;
    }

    var dest = await notepadAskDestination();
    if (!dest) return;

    var state = getNotepadInstance(instanceId);
    var currentName = state.currentFile || 'untitled.txt';

    if (dest === 'server' && typeof window.showServerSaveDialog === 'function') {
        await notepadServerSave(panel, instanceId, currentName);
    } else if ((dest === 'vfs' || dest === 'home') && typeof window.showVfsSaveDialog === 'function') {
        await notepadVfsSave(panel, instanceId, currentName);
    } else {
        var fileName = prompt('Save as:', currentName);
        if (fileName === null) return;
        if (!fileName.trim()) {
            updateNotepadStatusInstance(panel, 'Filename cannot be empty');
            return;
        }
        downloadNotepadFileInstance(panel, instanceId, fileName.trim());
    }
}

async function notepadServerSave(panel, instanceId, defaultFilename) {
    var textarea = panel.querySelector('.notepad-textarea');
    if (!textarea) return;
    var content = textarea.value;
    var result = await window.showServerSaveDialog(defaultFilename, content, { rawText: true, recentApp: 'notepad' });
    if (result.saved) {
        var savedName = result.path.split('/').pop();
        panel.setAttribute('data-current-file', savedName);
        setNotepadInstance(instanceId, { currentFile: savedName, modified: false, content: content });
        updateNotepadTitleInstance(panel, instanceId);
        updateNotepadStatusInstance(panel, 'Saved to Server: ' + savedName);
        updateNotepadTaskbarEntry(panel.id, savedName);
        saveAllNotepadInstances();
        panel._notepadLastSave = normalizeStorageSaveTarget({ destination: 'server', serverPath: result.path });
    }
}

async function notepadVfsSave(panel, instanceId, defaultFilename) {
    var textarea = panel.querySelector('.notepad-textarea');
    if (!textarea) return;
    var content = textarea.value;
    var result = await window.showVfsSaveDialog(defaultFilename, content, { recentApp: 'notepad', mimeType: 'text/plain' });
    if (result.saved) {
        var savedName = result.path.split('/').pop();
        panel.setAttribute('data-current-file', savedName);
        setNotepadInstance(instanceId, { currentFile: savedName, modified: false, content: content });
        updateNotepadTitleInstance(panel, instanceId);
        updateNotepadStatusInstance(panel, 'Saved to Home: ' + savedName);
        updateNotepadTaskbarEntry(panel.id, savedName);
        saveAllNotepadInstances();
        panel._notepadLastSave = normalizeStorageSaveTarget({ destination: 'home', vfsPath: result.path });
    }
}

async function notepadQuickSave(panel, instanceId) {
    var textarea = panel.querySelector('.notepad-textarea');
    if (!textarea) return;
    var content = textarea.value;
    var s = normalizeStorageSaveTarget(panel._notepadLastSave) || panel._notepadLastSave;
    panel._notepadLastSave = s;
    if (!s || !s.destination) {
        // No valid save target — fall back to Save As
        notepadSaveAsInstance(panel, instanceId);
        return;
    }
    try {
        if (s.destination === 'server') {
            var shouldCompress = /\.br$/i.test((s.serverPath || ''));
            await window.silentServerSave(s.serverPath, content, shouldCompress, { rawText: true, recentApp: 'notepad' });
        } else if (s.destination === 'vfs' || s.destination === 'home') {
            await window.silentVfsSave(s.vfsPath, content, { appId: 'notepad', mimeType: 'text/plain' });
        } else {
            downloadNotepadFileInstance(panel, instanceId, s.downloadFilename);
            return; // downloadNotepadFileInstance already updates state
        }
        var savedName = getStorageSaveTargetDisplayName(s);
        setNotepadInstance(instanceId, { modified: false, content: content });
        updateNotepadTitleInstance(panel, instanceId);
        updateNotepadStatusInstance(panel, 'Saved: ' + savedName);
        saveAllNotepadInstances();
        // Brief visual confirmation
        if (typeof window.showExperienceNotification === 'function') {
            window.showExperienceNotification('Saved: ' + savedName, '#4CAF50', 'white', 1500);
        }
    } catch (err) {
        updateNotepadStatusInstance(panel, 'Save failed: ' + err.message);
        if (typeof window.showExperienceNotification === 'function') {
            window.showExperienceNotification('Save failed: ' + err.message, '#f44336', 'white', 3000);
        }
        panel._notepadLastSave = null;
    }
}


function notepadAskSource() {
    if (typeof window.showLoadSourceDialog !== 'function') return Promise.resolve('file');
    return window.showLoadSourceDialog().then(function(r) {
        if (!r) return null;
        if (r.mount === 'home' || r.source === 'vfs') return 'home';
        if (r.mount === 'server' || r.source === 'server') return 'server';
        if (r.source === 'file') return 'file';
        return r.source || null;
    });
}


function downloadNotepadFileInstance(panel, instanceId, fileName) {
    const textarea = panel.querySelector('.notepad-textarea');
    if (!textarea) return;

    const content = textarea.value;

    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    if (typeof window.saveFileLocally === 'function') {
        window.saveFileLocally(fileName, blob);
    } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    panel.setAttribute('data-current-file', fileName);
    setNotepadInstance(instanceId, { currentFile: fileName, modified: false, content: content });
    updateNotepadTitleInstance(panel, instanceId);
    updateNotepadStatusInstance(panel, 'Saved: ' + fileName);
    updateNotepadTaskbarEntry(panel.id, fileName);
    saveAllNotepadInstances();
    panel._notepadLastSave = { destination: 'file', downloadFilename: fileName };
}

// === INSTANCE EDIT OPERATIONS ===

function notepadUndoInstance(panel) {
    closeNotepadMenusInstance(panel);
    document.execCommand('undo');
}

function notepadCutInstance(panel) {
    closeNotepadMenusInstance(panel);
    const textarea = panel.querySelector('.notepad-textarea');
    if (textarea) {
        textarea.focus();
        document.execCommand('cut');
    }
}

function notepadCopyInstance(panel) {
    closeNotepadMenusInstance(panel);
    const textarea = panel.querySelector('.notepad-textarea');
    if (textarea) {
        textarea.focus();
        document.execCommand('copy');
    }
}

async function notepadPasteInstance(panel, instanceId) {
    closeNotepadMenusInstance(panel);
    const textarea = panel.querySelector('.notepad-textarea');
    if (textarea) {
        textarea.focus();
        try {
            const text = await navigator.clipboard.readText();
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;
            textarea.value = textarea.value.substring(0, start) + text + textarea.value.substring(end);
            textarea.selectionStart = textarea.selectionEnd = start + text.length;
            setNotepadInstance(instanceId, { modified: true });
            updateNotepadTitleInstance(panel, instanceId);
        } catch (err) {
            document.execCommand('paste');
        }
    }
}

function notepadDeleteInstance(panel) {
    closeNotepadMenusInstance(panel);
    const textarea = panel.querySelector('.notepad-textarea');
    if (textarea) {
        textarea.focus();
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        if (start !== end) {
            textarea.value = textarea.value.substring(0, start) + textarea.value.substring(end);
            textarea.selectionStart = textarea.selectionEnd = start;
        }
    }
}

function notepadSelectAllInstance(panel) {
    closeNotepadMenusInstance(panel);
    const textarea = panel.querySelector('.notepad-textarea');
    if (textarea) {
        textarea.focus();
        textarea.select();
    }
}

function notepadInsertDateTimeInstance(panel, instanceId) {
    closeNotepadMenusInstance(panel);
    const textarea = panel.querySelector('.notepad-textarea');
    if (textarea) {
        const dateTime = new Date().toLocaleString();
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        textarea.value = textarea.value.substring(0, start) + dateTime + textarea.value.substring(end);
        textarea.selectionStart = textarea.selectionEnd = start + dateTime.length;
        setNotepadInstance(instanceId, { modified: true });
        updateNotepadTitleInstance(panel, instanceId);
    }
}

// === INSTANCE FORMAT OPERATIONS ===

function notepadToggleWordWrapInstance(panel) {
    closeNotepadMenusInstance(panel);
    const textarea = panel.querySelector('.notepad-textarea');
    const wordWrapBtn = panel.querySelector('[data-original-id="notepadWordWrap"]');

    if (textarea && wordWrapBtn) {
        textarea.classList.toggle('word-wrap');
        wordWrapBtn.classList.toggle('checked');
    }
}

function notepadShowFontDialogInstance(panel) {
    closeNotepadMenusInstance(panel);
    var textarea = panel.querySelector('.notepad-textarea');
    if (!textarea) return;

    // Get current font settings from textarea
    var computedStyle = window.getComputedStyle(textarea);
    var currentFamily = textarea.style.fontFamily || computedStyle.fontFamily || "'Consolas', 'Courier New', monospace";
    var currentSize = parseInt(textarea.style.fontSize) || parseInt(computedStyle.fontSize) || 14;

    var fonts = [
        { label: 'Consolas', value: "'Consolas', 'Courier New', monospace" },
        { label: 'Courier New', value: "'Courier New', Courier, monospace" },
        { label: 'Lucida Console', value: "'Lucida Console', Monaco, monospace" },
        { label: 'Arial', value: "Arial, Helvetica, sans-serif" },
        { label: 'Times New Roman', value: "'Times New Roman', Times, serif" },
        { label: 'Georgia', value: "Georgia, serif" },
        { label: 'Verdana', value: "Verdana, Geneva, sans-serif" },
        { label: 'Tahoma', value: "Tahoma, Geneva, sans-serif" },
        { label: 'Trebuchet MS', value: "'Trebuchet MS', Helvetica, sans-serif" },
        { label: 'Comic Sans MS', value: "'Comic Sans MS', cursive" },
        { label: 'Impact', value: "Impact, Charcoal, sans-serif" },
        { label: 'Segoe UI', value: "'Segoe UI', Tahoma, Geneva, sans-serif" }
    ];

    var sizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

    // Find current font index
    var currentFontIdx = 0;
    for (var i = 0; i < fonts.length; i++) {
        if (currentFamily.indexOf(fonts[i].label) !== -1) {
            currentFontIdx = i;
            break;
        }
    }

    // Build dialog
    var overlay = document.createElement('div');
    overlay.className = 'custom-dialog-overlay';

    var dialog = document.createElement('div');
    dialog.className = 'custom-dialog';
    dialog.style.width = '420px';

    dialog.innerHTML =
        '<div class="custom-dialog-header info">' +
            '<span class="dialog-icon">A</span>' +
            '<h3>Font</h3>' +
        '</div>' +
        '<div class="custom-dialog-body" style="padding: 16px;">' +
            '<div style="display: flex; gap: 12px; margin-bottom: 12px;">' +
                '<div style="flex: 2;">' +
                    '<label style="display: block; font-size: 12px; font-weight: 600; margin-bottom: 4px; color: #333;">Font:</label>' +
                    '<select id="fontDialogFamily" style="width: 100%; padding: 6px 8px; border: 2px solid #e0e0e0; border-radius: 4px; font-size: 13px; background: #fff;">' +
                        fonts.map(function(f, idx) {
                            return '<option value="' + idx + '"' + (idx === currentFontIdx ? ' selected' : '') + ' style="font-family: ' + f.value + ';">' + f.label + '</option>';
                        }).join('') +
                    '</select>' +
                '</div>' +
                '<div style="flex: 1;">' +
                    '<label style="display: block; font-size: 12px; font-weight: 600; margin-bottom: 4px; color: #333;">Size:</label>' +
                    '<select id="fontDialogSize" style="width: 100%; padding: 6px 8px; border: 2px solid #e0e0e0; border-radius: 4px; font-size: 13px; background: #fff;">' +
                        sizes.map(function(s) {
                            return '<option value="' + s + '"' + (s === currentSize ? ' selected' : '') + '>' + s + '</option>';
                        }).join('') +
                    '</select>' +
                '</div>' +
            '</div>' +
            '<label style="display: block; font-size: 12px; font-weight: 600; margin-bottom: 4px; color: #333;">Preview:</label>' +
            '<div id="fontDialogPreview" style="border: 2px solid #e0e0e0; border-radius: 4px; padding: 10px; min-height: 50px; background: #fff; font-family: ' + fonts[currentFontIdx].value + '; font-size: ' + currentSize + 'px; color: #333;">AaBbYyZz 0123456789</div>' +
        '</div>' +
        '<div class="custom-dialog-footer">' +
            '<button class="custom-dialog-btn custom-dialog-btn-secondary" id="fontDialogCancel">Cancel</button>' +
            '<button class="custom-dialog-btn custom-dialog-btn-primary" id="fontDialogOK">OK</button>' +
        '</div>';

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    var familySelect = dialog.querySelector('#fontDialogFamily');
    var sizeSelect = dialog.querySelector('#fontDialogSize');
    var preview = dialog.querySelector('#fontDialogPreview');

    function updatePreview() {
        var fi = parseInt(familySelect.value);
        var sz = parseInt(sizeSelect.value);
        preview.style.fontFamily = fonts[fi].value;
        preview.style.fontSize = sz + 'px';
    }

    familySelect.addEventListener('change', updatePreview);
    sizeSelect.addEventListener('change', updatePreview);

    function closeOverlay() {
        overlay.style.animation = 'fadeOut 0.15s ease';
        setTimeout(function() {
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        }, 150);
    }

    dialog.querySelector('#fontDialogOK').addEventListener('click', function() {
        var fi = parseInt(familySelect.value);
        var sz = parseInt(sizeSelect.value);
        textarea.style.fontFamily = fonts[fi].value;
        textarea.style.fontSize = sz + 'px';
        // Save font settings in instance data
        var instanceId = panel.getAttribute('data-instance-id');
        if (instanceId) {
            var state = getNotepadInstance(instanceId);
            state.fontFamily = fonts[fi].value;
            state.fontSize = sz;
            setNotepadInstance(instanceId, state);
            saveAllNotepadInstances();
        }
        closeOverlay();
    });

    dialog.querySelector('#fontDialogCancel').addEventListener('click', closeOverlay);

    overlay.addEventListener('click', function(e) {
        if (e.target === overlay) closeOverlay();
    });

    var handleKey = function(e) {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            document.removeEventListener('keydown', handleKey);
            closeOverlay();
        } else if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            document.removeEventListener('keydown', handleKey);
            dialog.querySelector('#fontDialogOK').click();
        }
    };
    document.addEventListener('keydown', handleKey);
}

// === INSTANCE KEYBOARD HANDLING ===

function handleNotepadKeyboardInstance(e, panel, instanceId) {
    if (e.key === 'F5') {
        e.preventDefault();
        notepadInsertDateTimeInstance(panel, instanceId);
        return;
    }

    if (!e.ctrlKey) return;

    switch (e.key.toLowerCase()) {
        case 'n':
            e.preventDefault();
            notepadNewInstance(panel, instanceId);
            break;
        case 'o':
            e.preventDefault();
            notepadOpenInstance(panel, instanceId);
            break;
        case 's':
            e.preventDefault();
            if (e.shiftKey) {
                notepadSaveAsInstance(panel, instanceId);
            } else {
                notepadSaveInstance(panel, instanceId);
            }
            break;
    }
}

/**
 * Initialize Notepad functionality (for first/template notepad)
 */
function initNotepad() {
    const panel = document.getElementById('notepadPanel');
    if (!panel) return;

    // IMPORTANT: Keep the template notepad hidden - it's only used as a template for cloning
    panel.style.display = 'none';
    panel.classList.remove('open');

    // Remove any taskbar entry for the template (it shouldn't have one)
    const taskbar = document.getElementById('taskbar');
    if (taskbar) {
        const templateEntry = taskbar.querySelector('[data-panel-id="notepadPanel"]');
        if (templateEntry) {
            templateEntry.remove();
        }
    }

    const textarea = document.getElementById('notepadTextarea');
    const fileInput = document.getElementById('notepadFileInput');

    // Load saved content from localStorage (for the template, in case it's used)
    loadNotepadContent();
    loadNotepadSettings();

    // Setup textarea events
    if (textarea) {
        // Update cursor position
        textarea.addEventListener('click', updateNotepadPosition);
        textarea.addEventListener('keyup', updateNotepadPosition);
        textarea.addEventListener('input', () => {
            notepadModified = true;
            updateNotepadTitle();
            saveNotepadContent();
        });
    }

    // Setup file input
    if (fileInput) {
        fileInput.addEventListener('change', handleNotepadFileOpen);
    }

    // Setup close button
    const closeBtn = document.getElementById('closeNotepad');
    if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleNotepadPanel();
        });
    }

    // Setup menu buttons
    setupNotepadMenus();

    // Setup keyboard shortcuts within notepad
    if (textarea) {
        textarea.addEventListener('keydown', handleNotepadKeyboard);
    }

    // Close menus when clicking outside
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.notepad-menu-item')) {
            closeNotepadMenus();
        }
    });

    // Restore any saved notepad instances
    restoreNotepadInstances();
}

/**
 * Setup notepad menu interactions
 */
function setupNotepadMenus() {
    // File menu
    const newBtn = document.getElementById('notepadNew');
    const openBtn = document.getElementById('notepadOpen');
    const saveBtn = document.getElementById('notepadSave');
    const saveAsBtn = document.getElementById('notepadSaveAs');
    const exitBtn = document.getElementById('notepadExit');

    if (newBtn) newBtn.addEventListener('click', notepadNew);
    if (openBtn) openBtn.addEventListener('click', notepadOpen);
    if (saveBtn) saveBtn.addEventListener('click', notepadSave);
    if (saveAsBtn) saveAsBtn.addEventListener('click', notepadSaveAs);
    if (exitBtn) exitBtn.addEventListener('click', () => toggleNotepadPanel());

    // Edit menu
    const undoBtn = document.getElementById('notepadUndo');
    const cutBtn = document.getElementById('notepadCut');
    const copyBtn = document.getElementById('notepadCopy');
    const pasteBtn = document.getElementById('notepadPaste');
    const deleteBtn = document.getElementById('notepadDelete');
    const selectAllBtn = document.getElementById('notepadSelectAll');
    const dateTimeBtn = document.getElementById('notepadDateTime');

    if (undoBtn) undoBtn.addEventListener('click', notepadUndo);
    if (cutBtn) cutBtn.addEventListener('click', notepadCut);
    if (copyBtn) copyBtn.addEventListener('click', notepadCopy);
    if (pasteBtn) pasteBtn.addEventListener('click', notepadPaste);
    if (deleteBtn) deleteBtn.addEventListener('click', notepadDelete);
    if (selectAllBtn) selectAllBtn.addEventListener('click', notepadSelectAll);
    if (dateTimeBtn) dateTimeBtn.addEventListener('click', notepadInsertDateTime);

    // Format menu
    const wordWrapBtn = document.getElementById('notepadWordWrap');
    const fontBtn = document.getElementById('notepadFont');

    if (wordWrapBtn) wordWrapBtn.addEventListener('click', notepadToggleWordWrap);
    if (fontBtn) fontBtn.addEventListener('click', notepadShowFontDialog);

    // Help menu
    const aboutBtn = document.getElementById('notepadAbout');
    if (aboutBtn) aboutBtn.addEventListener('click', notepadShowAbout);

    // Toggle menus on button click
    const menuBtns = document.querySelectorAll('.notepad-menu-btn');
    menuBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const menuItem = btn.closest('.notepad-menu-item');
            const wasActive = menuItem.classList.contains('active');
            closeNotepadMenus();
            if (!wasActive) {
                menuItem.classList.add('active');
            }
        });
    });
}

/**
 * Close all notepad menus
 */
function closeNotepadMenus() {
    const menuItems = document.querySelectorAll('.notepad-menu-item');
    menuItems.forEach(item => item.classList.remove('active'));
}

/**
 * Handle keyboard shortcuts in notepad
 */
function handleNotepadKeyboard(e) {
    // F5 - Insert date/time
    if (e.key === 'F5') {
        e.preventDefault();
        notepadInsertDateTime();
        return;
    }

    // Only handle Ctrl combinations when notepad is focused
    if (!e.ctrlKey) return;

    switch (e.key.toLowerCase()) {
        case 'n':
            e.preventDefault();
            notepadNew();
            break;
        case 'o':
            e.preventDefault();
            notepadOpen();
            break;
        case 's':
            e.preventDefault();
            if (e.shiftKey) {
                notepadSaveAs();
            } else {
                notepadSave();
            }
            break;
    }
}

/**
 * Toggle notepad panel visibility - now creates new instances
 */
function toggleNotepadPanel() {
    // Always create a new notepad instance
    createNotepadInstance();
}

/**
 * Update notepad title based on file and modified state
 */
function updateNotepadTitle() {
    const header = document.querySelector('.notepad-header h3');
    if (!header) return;

    const fileName = notepadCurrentFile || 'Untitled';
    const modifiedMark = notepadModified ? '*' : '';
    header.innerHTML = `${renderIcon('notepad', 'app-icon panel-title-icon')} ${modifiedMark}${escapeAppText(fileName)} - Notepad`;
}

/**
 * Update cursor position display
 */
function updateNotepadPosition() {
    const textarea = document.getElementById('notepadTextarea');
    const positionSpan = document.getElementById('notepadPosition');
    if (!textarea || !positionSpan) return;

    const text = textarea.value.substring(0, textarea.selectionStart);
    const lines = text.split('\n');
    const line = lines.length;
    const col = lines[lines.length - 1].length + 1;

    positionSpan.textContent = `Ln ${line}, Col ${col}`;
}

/**
 * Save notepad content to localStorage
 */
function saveNotepadContent() {
    const textarea = document.getElementById('notepadTextarea');
    if (!textarea) return;

    const data = {
        content: textarea.value,
        fileName: notepadCurrentFile,
        modified: notepadModified,
        timestamp: Date.now()
    };

    appStorage.setItem(NOTEPAD_STORAGE_KEY, JSON.stringify(data));
}

/**
 * Load notepad content from localStorage
 */
function loadNotepadContent() {
    const textarea = document.getElementById('notepadTextarea');
    if (!textarea) return;

    const saved = appStorage.getItem(NOTEPAD_STORAGE_KEY);
    if (saved) {
        try {
            const data = JSON.parse(saved);
            textarea.value = data.content || '';
            notepadCurrentFile = data.fileName || null;
            notepadModified = data.modified || false;
            updateNotepadTitle();
            updateNotepadPosition();
        } catch (e) {
            // Invalid JSON, start fresh
        }
    }
}

/**
 * Save notepad settings to localStorage
 */
function saveNotepadSettings() {
    const textarea = document.getElementById('notepadTextarea');
    const wordWrapBtn = document.getElementById('notepadWordWrap');

    const settings = {
        wordWrap: wordWrapBtn?.classList.contains('checked') || false
    };

    appStorage.setItem(NOTEPAD_SETTINGS_KEY, JSON.stringify(settings));
}

/**
 * Load notepad settings from localStorage
 */
function loadNotepadSettings() {
    const saved = appStorage.getItem(NOTEPAD_SETTINGS_KEY);
    if (saved) {
        try {
            const settings = JSON.parse(saved);

            if (settings.wordWrap) {
                const textarea = document.getElementById('notepadTextarea');
                const wordWrapBtn = document.getElementById('notepadWordWrap');
                if (textarea) textarea.classList.add('word-wrap');
                if (wordWrapBtn) wordWrapBtn.classList.add('checked');
            }
        } catch (e) { }
    }
}

// === FILE OPERATIONS ===

/**
 * Create new file
 */
function notepadNew() {
    closeNotepadMenus();

    if (notepadModified) {
        if (!confirm('Do you want to save changes to ' + (notepadCurrentFile || 'Untitled') + '?')) {
            // User cancelled, but we'll still clear (like original Notepad "Don't Save")
        }
    }

    const textarea = document.getElementById('notepadTextarea');
    if (textarea) {
        textarea.value = '';
    }

    notepadCurrentFile = null;
    notepadModified = false;
    updateNotepadTitle();
    updateNotepadPosition();
    saveNotepadContent();

    updateNotepadStatus('New file created');
}

// Template notepad last save state
var _notepadTemplateLastSave = null;

async function notepadOpen() {
    closeNotepadMenus();
    if (typeof window.showStorageDialog === 'function') {
        var storageResult = await window.showStorageDialog({
            mode: 'open',
            title: 'Open Text File',
            message: 'Choose where to open the text file from.',
            recentApp: 'notepad',
            allowFile: true,
            allowHome: true,
            allowServer: true
        });
        if (!storageResult || !storageResult.loaded) return;
        var textareaStorage = document.getElementById('notepadTextarea');
        if (textareaStorage) textareaStorage.value = String(storageResult.content || '');
        notepadCurrentFile = storageResult.filename || 'untitled.txt';
        notepadModified = false;
        updateNotepadTitle();
        updateNotepadPosition();
        saveNotepadContent();
        updateNotepadStatus('Opened: ' + notepadCurrentFile);
        _notepadTemplateLastSave = normalizeStorageSaveTarget(
            storageResult.source === 'server'
                ? { destination: 'server', serverPath: getStorageDialogBackendPath(storageResult), canonicalPath: storageResult.canonicalPath || '' }
                : (storageResult.source === 'home'
                    ? { destination: 'home', vfsPath: getStorageDialogBackendPath(storageResult), canonicalPath: storageResult.canonicalPath || '' }
                    : null)
        );
        return;
    }
    var source = await notepadAskSource();
    if (!source) return;
    if (source === 'server' && typeof window.showServerOpenDialog === 'function') {
        var result = await window.showServerOpenDialog({ recentApp: 'notepad' });
        if (result.loaded && result.content != null) {
            var textarea = document.getElementById('notepadTextarea');
            if (textarea) textarea.value = result.content;
            notepadCurrentFile = result.filename;
            notepadModified = false;
            updateNotepadTitle();
            updateNotepadPosition();
            saveNotepadContent();
            updateNotepadStatus('Opened: ' + result.filename);
            _notepadTemplateLastSave = normalizeStorageSaveTarget({ destination: 'server', serverPath: result.path, canonicalPath: result.canonicalPath || '' });
        }
    } else if ((source === 'vfs' || source === 'home') && typeof window.showVfsOpenDialog === 'function') {
        var vfsResult = await window.showVfsOpenDialog({ recentApp: 'notepad' });
        if (vfsResult.loaded && vfsResult.content != null) {
            var textarea2 = document.getElementById('notepadTextarea');
            if (textarea2) textarea2.value = String(vfsResult.content);
            notepadCurrentFile = vfsResult.filename;
            notepadModified = false;
            updateNotepadTitle();
            updateNotepadPosition();
            saveNotepadContent();
            updateNotepadStatus('Opened: ' + vfsResult.filename);
            _notepadTemplateLastSave = normalizeStorageSaveTarget({ destination: 'home', vfsPath: vfsResult.path, canonicalPath: vfsResult.canonicalPath || '' });
        }
    } else {
        var fileInput = document.getElementById('notepadFileInput');
        if (fileInput) fileInput.click();
    }
}

function handleNotepadFileOpen(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
        const textarea = document.getElementById('notepadTextarea');
        if (textarea) textarea.value = event.target.result;
        notepadCurrentFile = file.name;
        notepadModified = false;
        updateNotepadTitle();
        updateNotepadPosition();
        saveNotepadContent();
        updateNotepadStatus('Opened: ' + file.name);
        _notepadTemplateLastSave = null;
    };
    reader.onerror = () => { updateNotepadStatus('Error reading file'); };
    reader.readAsText(file);
    e.target.value = '';
}

async function notepadSave() {
    closeNotepadMenus();
    if (_notepadTemplateLastSave) {
        await notepadTemplateQuickSave();
        return;
    }
    if (!notepadCurrentFile) { notepadSaveAs(); return; }
    if (typeof window.showStorageDialog === 'function') {
        await notepadTemplateSaveViaStorageDialog(notepadCurrentFile);
        return;
    }
    var dest = await notepadAskDestination();
    if (!dest) return;
    if (dest === 'server' && typeof window.showServerSaveDialog === 'function') {
        await notepadTemplateServerSave(notepadCurrentFile);
    } else if ((dest === 'vfs' || dest === 'home') && typeof window.showVfsSaveDialog === 'function') {
        await notepadTemplateVfsSave(notepadCurrentFile);
    } else {
        downloadNotepadFile(notepadCurrentFile);
    }
}

async function notepadSaveAs() {
    closeNotepadMenus();
    if (typeof window.showStorageDialog === 'function') {
        await notepadTemplateSaveViaStorageDialog(notepadCurrentFile || 'untitled.txt');
        return;
    }
    var dest = await notepadAskDestination();
    if (!dest) return;
    var currentName = notepadCurrentFile || 'untitled.txt';
    if (dest === 'server' && typeof window.showServerSaveDialog === 'function') {
        await notepadTemplateServerSave(currentName);
    } else if ((dest === 'vfs' || dest === 'home') && typeof window.showVfsSaveDialog === 'function') {
        await notepadTemplateVfsSave(currentName);
    } else {
        var fileName = prompt('Save as:', currentName);
        if (fileName === null) return;
        if (!fileName.trim()) { updateNotepadStatus('Filename cannot be empty'); return; }
        downloadNotepadFile(fileName.trim());
    }
}

async function notepadTemplateServerSave(defaultFilename) {
    var textarea = document.getElementById('notepadTextarea');
    if (!textarea) return;
    var content = textarea.value;
    var result = await window.showServerSaveDialog(defaultFilename, content, { rawText: true, recentApp: 'notepad' });
    if (result.saved) {
        var savedName = result.path.split('/').pop();
        notepadCurrentFile = savedName;
        notepadModified = false;
        updateNotepadTitle();
        saveNotepadContent();
        updateNotepadStatus('Saved to Server: ' + savedName);
        _notepadTemplateLastSave = normalizeStorageSaveTarget({ destination: 'server', serverPath: result.path, canonicalPath: result.canonicalPath || '' });
    }
}

async function notepadTemplateVfsSave(defaultFilename) {
    var textarea = document.getElementById('notepadTextarea');
    if (!textarea) return;
    var content = textarea.value;
    var result = await window.showVfsSaveDialog(defaultFilename, content, { recentApp: 'notepad', mimeType: 'text/plain' });
    if (result.saved) {
        var savedName = result.path.split('/').pop();
        notepadCurrentFile = savedName;
        notepadModified = false;
        updateNotepadTitle();
        saveNotepadContent();
        updateNotepadStatus('Saved to Home: ' + savedName);
        _notepadTemplateLastSave = normalizeStorageSaveTarget({ destination: 'home', vfsPath: result.path, canonicalPath: result.canonicalPath || '' });
    }
}

async function notepadTemplateSaveViaStorageDialog(defaultFilename) {
    var textarea = document.getElementById('notepadTextarea');
    if (!textarea || typeof window.showStorageDialog !== 'function') return;
    var content = textarea.value;
    var result = await window.showStorageDialog({
        mode: 'save',
        title: 'Save Text File',
        message: 'Choose where to save the text file.',
        defaultFilename: defaultFilename,
        content: content,
        rawText: true,
        mimeType: 'text/plain',
        recentApp: 'notepad',
        allowDownload: true,
        allowHome: true,
        allowServer: true
    });
    if (!result || !result.saved) return;

    var savedName = String(result.filename || result.displayPath || defaultFilename || 'untitled.txt').trim() || 'untitled.txt';
    notepadCurrentFile = savedName;
    notepadModified = false;
    updateNotepadTitle();
    saveNotepadContent();

    var statusPrefix = 'Saved to This Device: ';
    if (result.destination === 'server') statusPrefix = 'Saved to Server: ';
    else if (result.destination === 'home') statusPrefix = 'Saved to Home: ';
    updateNotepadStatus(statusPrefix + savedName);

    _notepadTemplateLastSave = normalizeStorageSaveTarget(
        result.destination === 'server'
            ? { destination: 'server', serverPath: getStorageDialogBackendPath(result), canonicalPath: result.canonicalPath || '' }
            : (result.destination === 'home'
                ? { destination: 'home', vfsPath: getStorageDialogBackendPath(result), canonicalPath: result.canonicalPath || '' }
                : { destination: 'file', downloadFilename: savedName })
    );
}

async function notepadTemplateQuickSave() {
    var textarea = document.getElementById('notepadTextarea');
    if (!textarea) return;
    var content = textarea.value;
    var s = normalizeStorageSaveTarget(_notepadTemplateLastSave) || _notepadTemplateLastSave;
    _notepadTemplateLastSave = s;
    try {
        if (s.destination === 'server') {
            var shouldCompress = /\.br$/i.test((s.serverPath || ''));
            await window.silentServerSave(s.serverPath, content, shouldCompress, { rawText: true, recentApp: 'notepad' });
            updateNotepadStatus('Saved: ' + getStorageSaveTargetDisplayName(s));
        } else if (s.destination === 'vfs' || s.destination === 'home') {
            await window.silentVfsSave(s.vfsPath, content, { appId: 'notepad', mimeType: 'text/plain' });
            updateNotepadStatus('Saved: ' + getStorageSaveTargetDisplayName(s));
        } else {
            downloadNotepadFile(s.downloadFilename);
        }
    } catch (err) {
        updateNotepadStatus('Save failed: ' + err.message);
        _notepadTemplateLastSave = null;
    }
}

function downloadNotepadFile(fileName) {
    const textarea = document.getElementById('notepadTextarea');
    if (!textarea) return;
    const content = textarea.value;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    if (typeof window.saveFileLocally === 'function') {
        window.saveFileLocally(fileName, blob);
    } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }
    notepadCurrentFile = fileName;
    notepadModified = false;
    updateNotepadTitle();
    saveNotepadContent();
    updateNotepadStatus('Saved: ' + fileName);
    _notepadTemplateLastSave = { destination: 'file', downloadFilename: fileName };
}

// === EDIT OPERATIONS ===

/**
 * Undo last action
 */
function notepadUndo() {
    closeNotepadMenus();
    document.execCommand('undo');
}

/**
 * Cut selected text
 */
function notepadCut() {
    closeNotepadMenus();
    const textarea = document.getElementById('notepadTextarea');
    if (textarea) {
        textarea.focus();
        document.execCommand('cut');
    }
}

/**
 * Copy selected text
 */
function notepadCopy() {
    closeNotepadMenus();
    const textarea = document.getElementById('notepadTextarea');
    if (textarea) {
        textarea.focus();
        document.execCommand('copy');
    }
}

/**
 * Paste from clipboard
 */
async function notepadPaste() {
    closeNotepadMenus();
    const textarea = document.getElementById('notepadTextarea');
    if (textarea) {
        textarea.focus();
        try {
            const text = await navigator.clipboard.readText();
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;
            textarea.value = textarea.value.substring(0, start) + text + textarea.value.substring(end);
            textarea.selectionStart = textarea.selectionEnd = start + text.length;
            notepadModified = true;
            updateNotepadTitle();
            saveNotepadContent();
        } catch (e) {
            // Fallback
            document.execCommand('paste');
        }
    }
}

/**
 * Delete selected text
 */
function notepadDelete() {
    closeNotepadMenus();
    const textarea = document.getElementById('notepadTextarea');
    if (textarea) {
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        if (start !== end) {
            textarea.value = textarea.value.substring(0, start) + textarea.value.substring(end);
            textarea.selectionStart = textarea.selectionEnd = start;
            notepadModified = true;
            updateNotepadTitle();
            saveNotepadContent();
        }
    }
}

/**
 * Select all text
 */
function notepadSelectAll() {
    closeNotepadMenus();
    const textarea = document.getElementById('notepadTextarea');
    if (textarea) {
        textarea.focus();
        textarea.select();
    }
}

/**
 * Insert current date/time
 */
function notepadInsertDateTime() {
    closeNotepadMenus();
    const textarea = document.getElementById('notepadTextarea');
    if (!textarea) return;

    const now = new Date();
    const dateTime = now.toLocaleString();

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    textarea.value = textarea.value.substring(0, start) + dateTime + textarea.value.substring(end);
    textarea.selectionStart = textarea.selectionEnd = start + dateTime.length;

    notepadModified = true;
    updateNotepadTitle();
    saveNotepadContent();
    textarea.focus();
}

// === FORMAT OPERATIONS ===

/**
 * Toggle word wrap
 */
function notepadToggleWordWrap() {
    closeNotepadMenus();
    const textarea = document.getElementById('notepadTextarea');
    const wordWrapBtn = document.getElementById('notepadWordWrap');

    if (textarea && wordWrapBtn) {
        textarea.classList.toggle('word-wrap');
        wordWrapBtn.classList.toggle('checked');
        saveNotepadSettings();
    }
}

/**
 * Show font dialog (opens font settings panel)
 */
function notepadShowFontDialog() {
    closeNotepadMenus();
    // Template version - delegate to instance version
    var panel = document.getElementById('notepadPanel');
    if (panel) notepadShowFontDialogInstance(panel);
}

// === HELP ===

/**
 * Show about dialog
 */
function notepadShowAbout() {
    closeNotepadMenus();
    alert('Notepad\n\nA simple text editor for Vellum OS for PWA and Web.\n\nVersion 1.0\n\nFeatures:\n- Open and save text files\n- Auto-save to browser storage\n- Word wrap toggle\n- Classic Notepad look and feel');
}

/**
 * Update status bar message
 */
function updateNotepadStatus(message) {
    const statusSpan = document.getElementById('notepadStatus');
    if (statusSpan) {
        statusSpan.textContent = message;
        // Reset to "Ready" after 3 seconds
        setTimeout(() => {
            statusSpan.textContent = 'Ready';
        }, 3000);
    }
}

// The lazy loader waits for the desktop and storage before loading this module.
initNotepad();

// Save notepad instances before page unload
window.addEventListener('beforeunload', () => {
    if (window.__fastRoomReload) return;
    if (notepadInstances.size > 0) {
        saveAllNotepadInstances();
    }
});

// Also save periodically to be safe
setInterval(() => {
    if (notepadInstances.size > 0) {
        saveAllNotepadInstances();
    }
}, 30000); // Every 30 seconds

// Expose for external use
window.VellumLazyFeatures.register('notepad', {
    toggleNotepadPanel,
    createNotepadInstance,
    saveAllNotepadInstances,
    notepadApplyOpenedContent
});
