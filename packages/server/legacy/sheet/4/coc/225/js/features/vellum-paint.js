// ============================================
// PAINT PANEL FUNCTIONALITY - MULTI-INSTANCE SUPPORT
// ============================================

const PAINT_STORAGE_KEY = 'coc_paint_data';
const PAINT_INSTANCES_KEY = 'coc_paint_instances';
const PAINT_CANVAS_PREFIX = 'coc_paint_canvas_';
const PAINT_CANVAS_MIGRATION_FLAG = 'coc_paint_canvas_migration_v1_done';

// Per-instance canvas storage helpers
function getPaintCanvasData(instanceId) {
    if (!instanceId) return '';
    return appStorage.getItem(PAINT_CANVAS_PREFIX + instanceId) || '';
}
function setPaintCanvasData(instanceId, data) {
    if (!instanceId) return;
    if (data) { appStorage.setItem(PAINT_CANVAS_PREFIX + instanceId, data); }
    else { appStorage.removeItem(PAINT_CANVAS_PREFIX + instanceId); }
}
function clearPaintCanvasData(instanceId) {
    if (!instanceId) return;
    appStorage.removeItem(PAINT_CANVAS_PREFIX + instanceId);
}

// Track all paint instances
let paintInstanceCounter = 0;
const paintInstances = new Map(); // Map of instanceId -> { canvas, ctx, previewCanvas, previewCtx, state, currentFile }

/**
 * Get paint instance state
 */
function getPaintInstance(instanceId) {
    return paintInstances.get(instanceId) || null;
}

/**
 * Create default paint state for an instance
 */
function createDefaultPaintState() {
    return {
        tool: 'pencil',
        fgColor: '#000000',
        bgColor: '#ffffff',
        brushSize: 1,
        isDrawing: false,
        lastX: 0,
        lastY: 0,
        startX: 0,
        startY: 0,
        undoStack: [],
        redoStack: [],
        zoom: 1,
        snapshotData: null,
        polygonPoints: [],
        isPolygonMode: false,
        curveStep: 0,
        curveStart: null,
        curveEnd: null,
        selection: null,
        isMovingSelection: false,
        selMoveOffsetX: 0,
        selMoveOffsetY: 0,
        freeSelectPoints: []
    };
}

/**
 * Create a new paint instance
 */
function createPaintInstance() {
    paintInstanceCounter++;
    const instanceId = `paint_${paintInstanceCounter}`;
    const panelId = `paintPanel_${paintInstanceCounter}`;

    // Get the template paint panel
    const template = document.getElementById('paintPanel');
    if (!template) return null;

    // Clone the template
    const panel = template.cloneNode(true);
    panel.id = panelId;
    panel.setAttribute('data-instance-id', instanceId);
    panel.setAttribute('tabindex', '-1');
    panel.style.display = 'flex';
    panel.classList.add('open');
    panel.classList.remove('minimized');

    // Offset position from previous instances (cascade effect)
    const baseLeft = 120;
    const baseTop = 80;
    const offsetStep = 30;
    const offsetMultiplier = (paintInstanceCounter - 1) % 10;
    panel.style.left = (baseLeft + offsetMultiplier * offsetStep) + 'px';
    panel.style.top = (baseTop + offsetMultiplier * offsetStep) + 'px';

    // Update all IDs within the panel to be unique
    const elementsWithId = panel.querySelectorAll('[id]');
    elementsWithId.forEach(el => {
        const oldId = el.id;
        el.id = `${oldId}_${paintInstanceCounter}`;
        el.setAttribute('data-original-id', oldId);
    });

    // Update header title
    const headerTitle = panel.querySelector('.paint-header h3');
    if (headerTitle) {
        headerTitle.innerHTML = `${renderIcon('paint', 'app-icon panel-title-icon')} Untitled - Paint`;
    }

    // Add to DOM
    document.body.appendChild(panel);

    // Initialize this instance's canvas and state
    const canvas = panel.querySelector('[data-original-id="paintCanvas"]');
    const previewCanvas = panel.querySelector('[data-original-id="paintPreviewCanvas"]');

    if (!canvas) {
        panel.remove();
        return null;
    }

    const ctx = canvas.getContext('2d');
    let previewCtx = null;
    if (previewCanvas) {
        previewCtx = previewCanvas.getContext('2d');
        previewCanvas.width = canvas.width;
        previewCanvas.height = canvas.height;
    }

    // Set white background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Create instance state
    const state = createDefaultPaintState();

    // Store instance data
    paintInstances.set(instanceId, {
        panelId: panelId,
        canvas: canvas,
        ctx: ctx,
        previewCanvas: previewCanvas,
        previewCtx: previewCtx,
        state: state,
        currentFile: null,
        modified: false
    });

    // Save initial undo state
    paintSaveUndoStateInstance(instanceId);

    // Setup event listeners for this instance
    setupPaintInstanceEvents(panel, instanceId);

    // Make panel draggable and resizable
    if (typeof makePanelDraggable === 'function') {
        makePanelDraggable(panelId, '.paint-header');
    }
    if (typeof makeResizable === 'function') {
        makeResizable(panelId);
    }
    if (typeof setupPanelControls === 'function') {
        setupPanelControls(panelId, '.paint-canvas-container');
    }

    // Setup maximize button for this instance
    const maximizeBtn = panel.querySelector('.btn-maximize');
    if (maximizeBtn && typeof togglePanelMaximize === 'function') {
        maximizeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            togglePanelMaximize(panel, maximizeBtn);
        });
    }

    // Bring to front
    if (typeof bringToFront === 'function') {
        bringToFront(panel);
    }

    // Create taskbar entry
    createPaintTaskbarEntry(panelId, instanceId, null);

    // Update UI for this instance
    updatePaintColorsInstance(panel, instanceId);
    updatePaintToolSelectionInstance(panel, instanceId);
    updateCanvasSizeDisplayInstance(panel, instanceId);

    return { panel, instanceId, panelId };
}

/**
 * Create taskbar entry for paint instance
 */
function createPaintTaskbarEntry(panelId, instanceId, fileName) {
    const taskbar = document.getElementById('taskbar');
    if (!taskbar) return;

    let entry = taskbar.querySelector(`[data-panel-id="${panelId}"]`);

    if (!entry) {
        entry = document.createElement('div');
        entry.className = 'taskbar-entry';
        entry.setAttribute('data-panel-id', panelId);
        entry.setAttribute('data-instance-id', instanceId);

        entry.addEventListener('click', handleTaskbarEntryClick);

        // Right click context menu
        entry.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            const currentFileName = entry.getAttribute('data-filename') || null;
            showPaintTaskbarContextMenu(e, panelId, instanceId, currentFileName);
        });

        taskbar.appendChild(entry);

        // Update row visibility after adding entry
        if (typeof updateTaskbarRows === 'function') {
            setTimeout(updateTaskbarRows, 10);
        }
    }

    const displayName = fileName || 'Paint';
    setTaskbarEntryContent(entry, 'paint', displayName);
    entry.setAttribute('data-filename', fileName || '');
    applyTaskbarEntryPresentation(entry);
}

/**
 * Show context menu for paint taskbar entry
 */
function showPaintTaskbarContextMenu(e, panelId, instanceId, fileName) {
    const existingMenu = document.querySelector('.taskbar-context-menu');
    if (existingMenu) existingMenu.remove();

    const panel = document.getElementById(panelId);
    const isMinimized = panel && panel._minimizeState && panel._minimizeState.isMinimized;

    const menu = document.createElement('div');
    menu.className = 'taskbar-context-menu';
    menu.innerHTML = `
        <div class="taskbar-menu-header">${renderIcon('paint', 'app-icon taskbar-icon')} ${fileName || 'Paint'}</div>
        <div class="taskbar-menu-item" data-action="restore">${isMinimized ? 'Restore' : 'Minimize'}</div>
        <div class="taskbar-menu-separator"></div>
        <div class="taskbar-menu-item taskbar-menu-danger" data-action="close">Close</div>
    `;

    menu.style.position = 'fixed';
    menu.style.zIndex = '100002';

    // Add to DOM first to measure size
    document.body.appendChild(menu);

    positionTaskbarMenu(menu, e);

    menu.addEventListener('click', (menuEvent) => {
        const item = menuEvent.target.closest('.taskbar-menu-item');
        if (!item) return;

        const action = item.dataset.action;

        if (action === 'restore') {
            const minimizeBtn = panel?.querySelector('.btn-minimize');
            if (minimizeBtn) minimizeBtn.click();
        } else if (action === 'close') {
            closePaintInstance(panel, instanceId);
        }

        menu.remove();
    });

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
 * Update taskbar entry filename for paint instance
 */
function updatePaintTaskbarEntry(panelId, fileName) {
    const taskbar = document.getElementById('taskbar');
    if (!taskbar) return;

    const entry = taskbar.querySelector(`[data-panel-id="${panelId}"]`);
    if (!entry) return;

    const displayName = fileName || 'Paint';
    let titleSpan = entry.querySelector('.taskbar-entry-title');
    if (titleSpan) {
        titleSpan.textContent = displayName;
        entry.setAttribute('data-taskbar-title', displayName);
        entry.title = displayName;
    } else {
        setTaskbarEntryContent(entry, 'paint', displayName);
    }
    applyTaskbarEntryPresentation(entry);
    entry.setAttribute('data-filename', fileName || '');
}

/**
 * Remove taskbar entry for paint instance
 */
function removePaintTaskbarEntry(panelId) {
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
 * Close paint instance
 */
function closePaintInstance(panel, instanceId) {
    const instance = getPaintInstance(instanceId);

    if (instance && instance.modified) {
        if (!confirm('Do you want to save changes to ' + (instance.currentFile || 'Untitled') + '?')) {
            // Continue without saving
        }
    }

    // Remove from DOM
    disposeVellumPanelLifecycle(panel, 'paint-closed');
    panel.remove();

    // Remove taskbar entry
    removePaintTaskbarEntry(panel.id);

    // Remove from instances map
    paintInstances.delete(instanceId);

    // Remove the per-instance canvas key
    clearPaintCanvasData(instanceId);

    // Save remaining instances
    saveAllPaintInstances();
}

/**
 * Toggle paint panel - now creates new instances
 */
function togglePaintPanel() {
    // Always create a new paint instance
    createPaintInstance();
}

/**
 * Setup event listeners for a paint instance
 */
function setupPaintInstanceEvents(panel, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const canvas = instance.canvas;
    const previewCanvas = instance.previewCanvas;

    // Focus panel on canvas interaction for keyboard shortcuts
    canvas.addEventListener('mousedown', (e) => { panel.focus({ preventScroll: true }); });

    // Canvas mouse events
    canvas.addEventListener('mousedown', (e) => paintStartDrawInstance(e, instanceId));
    canvas.addEventListener('mousemove', (e) => {
        paintDrawInstance(e, instanceId);
        drawShapePreviewInstance(e, instanceId);
        updatePaintCoordsInstance(e, panel, instanceId);
    });
    canvas.addEventListener('mouseup', (e) => paintEndDrawInstance(e, instanceId));
    canvas.addEventListener('mouseleave', (e) => paintEndDrawInstance(e, instanceId));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    // Double-click to close polygon
    canvas.addEventListener('dblclick', (e) => {
        var inst = getPaintInstance(instanceId);
        if (inst && inst.state.isPolygonMode && inst.state.polygonPoints.length > 2) {
            var pts = inst.state.polygonPoints;
            var first = pts[0];
            var last = pts[pts.length - 1];
            inst.ctx.beginPath();
            inst.ctx.moveTo(last.x, last.y);
            inst.ctx.lineTo(first.x, first.y);
            inst.ctx.strokeStyle = inst.state.fgColor;
            inst.ctx.lineWidth = inst.state.brushSize;
            inst.ctx.lineCap = 'round';
            inst.ctx.stroke();
            inst.state.isPolygonMode = false;
            inst.state.polygonPoints = [];
            inst.modified = true;
            debouncedPaintSave();
            clearPreviewCanvasInstance(instanceId);
        }
    });

    // Tool buttons
    const toolBtns = panel.querySelectorAll('.paint-tool[data-tool]');
    toolBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const tool = btn.getAttribute('data-tool');
            if (tool) {
                // Commit text overlay when switching away from text tool
                commitPaintTextOverlay(instanceId);
                // Commit selection when switching away from select tool
                if ((instance.state.tool === 'rectselect' || instance.state.tool === 'freeselect') && tool !== 'rectselect' && tool !== 'freeselect') {
                    commitSelectionInstance(instanceId);
                }
                instance.state.tool = tool;
                updatePaintToolSelectionInstance(panel, instanceId);
            }
        });
    });

    // Color selection
    const colorBtns = panel.querySelectorAll('.paint-color');
    colorBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            const color = btn.getAttribute('data-color');
            if (e.button === 0) {
                instance.state.fgColor = color;
            }
            updatePaintColorsInstance(panel, instanceId);
        });
        btn.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            const color = btn.getAttribute('data-color');
            instance.state.bgColor = color;
            updatePaintColorsInstance(panel, instanceId);
        });
    });

    // Line width selector (classic MSPaint style - clickable boxes)
    const sizeGroup = panel.querySelector('[data-original-id="paintSizeGroup"]') || panel.querySelector('.paint-size-group');
    if (sizeGroup) {
        sizeGroup.querySelectorAll('.paint-size-option').forEach(opt => {
            opt.addEventListener('click', () => {
                sizeGroup.querySelectorAll('.paint-size-option').forEach(o => o.classList.remove('active'));
                opt.classList.add('active');
                instance.state.brushSize = parseInt(opt.getAttribute('data-size'));
            });
        });
    }

    // Menu handlers
    setupPaintMenusInstance(panel, instanceId);

    // Keyboard shortcuts for paint instance
    panel.addEventListener('keydown', (e) => {
        var inst = getPaintInstance(instanceId);
        if (!inst) return;
        // Don't intercept when typing in text overlay textarea
        if (e.target.classList.contains('paint-text-input')) return;

        if (e.ctrlKey && !e.shiftKey && e.key === 'z') {
            e.preventDefault();
            paintUndoInstance(instanceId);
        } else if (e.ctrlKey && e.key === 'y') {
            e.preventDefault();
            paintRedoInstance(instanceId);
        } else if (e.ctrlKey && e.key === 'c') {
            // Copy selection
            if (inst.state.selection && inst.state.selection.imageData) {
                e.preventDefault();
                inst._clipboard = {
                    imageData: cloneImageData(inst.state.selection.imageData),
                    width: inst.state.selection.width,
                    height: inst.state.selection.height
                };
            }
        } else if (e.ctrlKey && e.key === 'x') {
            // Cut selection
            if (inst.state.selection && inst.state.selection.imageData) {
                e.preventDefault();
                // Lift selection from canvas if not already lifted
                liftSelectionInstance(instanceId);
                inst._clipboard = {
                    imageData: cloneImageData(inst.state.selection.imageData),
                    width: inst.state.selection.width,
                    height: inst.state.selection.height
                };
                inst.state.selection = null;
                inst.state.isMovingSelection = false;
                clearPreviewCanvasInstance(instanceId);
                inst.modified = true;
                debouncedPaintSave();
            }
        } else if (e.ctrlKey && e.key === 'v') {
            // Paste from clipboard — enters placement mode (follows cursor, click to place)
            if (inst._clipboard && inst._clipboard.imageData) {
                e.preventDefault();
                commitSelectionInstance(instanceId);
                paintSaveUndoStateInstance(instanceId);
                inst.state.tool = 'rectselect';
                updatePaintToolSelectionInstance(panel, instanceId);
                var pasteX = Math.round((inst.canvas.width - inst._clipboard.width) / 2);
                var pasteY = Math.round((inst.canvas.height - inst._clipboard.height) / 2);
                inst.state.selection = {
                    x: Math.max(0, pasteX), y: Math.max(0, pasteY),
                    width: inst._clipboard.width,
                    height: inst._clipboard.height,
                    imageData: cloneImageData(inst._clipboard.imageData),
                    lifted: true,
                    pendingPaste: true
                };
                drawSelectionOutlineInstance(instanceId);
            }
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
            // Delete selection (lift from canvas and discard)
            if (inst.state.selection) {
                e.preventDefault();
                // Lift selection from canvas if not already lifted
                liftSelectionInstance(instanceId);
                inst.state.selection = null;
                inst.state.isMovingSelection = false;
                clearPreviewCanvasInstance(instanceId);
                inst.modified = true;
                debouncedPaintSave();
            }
        } else if (e.ctrlKey && e.key === 'a') {
            // Select all
            e.preventDefault();
            commitSelectionInstance(instanceId);
            paintSaveUndoStateInstance(instanceId);
            inst.state.tool = 'rectselect';
            updatePaintToolSelectionInstance(panel, instanceId);
            var w = inst.canvas.width, h = inst.canvas.height;
            var allData = inst.ctx.getImageData(0, 0, w, h);
            inst.state.selection = {
                x: 0, y: 0, width: w, height: h,
                imageData: allData,
                lifted: true
            };
            inst._clipboard = { imageData: cloneImageData(allData), width: w, height: h };
            inst.ctx.fillStyle = inst.state.bgColor;
            inst.ctx.fillRect(0, 0, w, h);
            drawSelectionOutlineInstance(instanceId);
        } else if (e.key === 'Escape') {
            // Deselect: commit selection to canvas and clear it
            if (inst.state.selection) {
                e.preventDefault();
                commitSelectionInstance(instanceId);
            }
        }
    });

    // Close button
    const closeBtn = panel.querySelector('.btn-close');
    if (closeBtn) {
        closeBtn.addEventListener('click', () => closePaintInstance(panel, instanceId));
    }
}

/**
 * Setup paint menu interactions for instance
 */
function setupPaintMenusInstance(panel, instanceId) {
    // Get menu buttons using data-original-id
    const getBtn = (id) => panel.querySelector(`[data-original-id="${id}"]`);

    // File menu
    const newBtn = getBtn('paintNew');
    const openBtn = getBtn('paintOpen');
    const saveBtn = getBtn('paintSave');
    const exitBtn = getBtn('paintExit');

    var saveAsBtn = getBtn('paintSaveAs');

    if (newBtn) newBtn.addEventListener('mousedown', () => paintNewInstance(panel, instanceId));
    if (openBtn) openBtn.addEventListener('mousedown', () => paintOpenFileInstance(panel, instanceId));
    if (saveBtn) saveBtn.addEventListener('mousedown', () => paintSaveFileInstance(panel, instanceId));
    if (saveAsBtn) saveAsBtn.addEventListener('mousedown', () => paintSaveAsInstance(panel, instanceId));
    if (exitBtn) exitBtn.addEventListener('mousedown', () => closePaintInstance(panel, instanceId));

    // Edit menu
    const undoBtn = getBtn('paintUndo');
    const redoBtn = getBtn('paintRedo');
    const clearBtn = getBtn('paintClear');

    if (undoBtn) undoBtn.addEventListener('mousedown', () => paintUndoInstance(instanceId));
    if (redoBtn) redoBtn.addEventListener('mousedown', () => paintRedoInstance(instanceId));
    if (clearBtn) clearBtn.addEventListener('mousedown', () => paintClearInstance(instanceId));

    // Edit menu - selection operations
    const cutBtn = getBtn('paintCut');
    const copyBtn = getBtn('paintCopy');
    const pasteBtn = getBtn('paintPaste');
    const deleteBtn = getBtn('paintDelete');
    const selectAllBtn = getBtn('paintSelectAll');

    if (cutBtn) cutBtn.addEventListener('mousedown', () => {
        closePaintMenusInstance(panel);
        var inst = getPaintInstance(instanceId);
        if (inst && inst.state.selection && inst.state.selection.imageData) {
            // Lift selection from canvas if not already lifted
            liftSelectionInstance(instanceId);
            inst._clipboard = {
                imageData: cloneImageData(inst.state.selection.imageData),
                width: inst.state.selection.width,
                height: inst.state.selection.height
            };
            inst.state.selection = null;
            inst.state.isMovingSelection = false;
            clearPreviewCanvasInstance(instanceId);
            inst.modified = true;
            debouncedPaintSave();
        }
    });

    if (copyBtn) copyBtn.addEventListener('mousedown', () => {
        closePaintMenusInstance(panel);
        var inst = getPaintInstance(instanceId);
        if (inst && inst.state.selection && inst.state.selection.imageData) {
            inst._clipboard = {
                imageData: cloneImageData(inst.state.selection.imageData),
                width: inst.state.selection.width,
                height: inst.state.selection.height
            };
        }
    });

    if (pasteBtn) pasteBtn.addEventListener('mousedown', () => {
        closePaintMenusInstance(panel);
        var inst = getPaintInstance(instanceId);
        if (inst && inst._clipboard && inst._clipboard.imageData) {
            commitSelectionInstance(instanceId);
            paintSaveUndoStateInstance(instanceId);
            inst.state.tool = 'rectselect';
            updatePaintToolSelectionInstance(panel, instanceId);
            var pasteX2 = Math.round((inst.canvas.width - inst._clipboard.width) / 2);
            var pasteY2 = Math.round((inst.canvas.height - inst._clipboard.height) / 2);
            inst.state.selection = {
                x: Math.max(0, pasteX2), y: Math.max(0, pasteY2),
                width: inst._clipboard.width,
                height: inst._clipboard.height,
                imageData: cloneImageData(inst._clipboard.imageData),
                lifted: true,
                pendingPaste: true
            };
            drawSelectionOutlineInstance(instanceId);
        }
    });

    if (deleteBtn) deleteBtn.addEventListener('mousedown', () => {
        closePaintMenusInstance(panel);
        var inst = getPaintInstance(instanceId);
        if (inst && inst.state.selection) {
            // Lift selection from canvas if not already lifted
            liftSelectionInstance(instanceId);
            inst.state.selection = null;
            inst.state.isMovingSelection = false;
            clearPreviewCanvasInstance(instanceId);
            inst.modified = true;
            debouncedPaintSave();
        }
    });

    if (selectAllBtn) selectAllBtn.addEventListener('mousedown', () => {
        closePaintMenusInstance(panel);
        var inst = getPaintInstance(instanceId);
        if (!inst) return;
        commitSelectionInstance(instanceId);
        paintSaveUndoStateInstance(instanceId);
        inst.state.tool = 'rectselect';
        updatePaintToolSelectionInstance(panel, instanceId);
        var w = inst.canvas.width, h = inst.canvas.height;
        var allData = inst.ctx.getImageData(0, 0, w, h);
        inst.state.selection = {
            x: 0, y: 0, width: w, height: h,
            imageData: allData,
            lifted: true
        };
        inst._clipboard = { imageData: cloneImageData(allData), width: w, height: h };
        inst.ctx.fillStyle = inst.state.bgColor;
        inst.ctx.fillRect(0, 0, w, h);
        drawSelectionOutlineInstance(instanceId);
    });

    var deselectBtn = getBtn('paintDeselect');
    if (deselectBtn) deselectBtn.addEventListener('mousedown', () => {
        closePaintMenusInstance(panel);
        commitSelectionInstance(instanceId);
    });

    // View menu
    const zoomInBtn = getBtn('paintZoomIn');
    const zoomOutBtn = getBtn('paintZoomOut');
    const zoomResetBtn = getBtn('paintZoomReset');

    if (zoomInBtn) zoomInBtn.addEventListener('mousedown', () => paintZoomInstance(instanceId, 1.25));
    if (zoomOutBtn) zoomOutBtn.addEventListener('mousedown', () => paintZoomInstance(instanceId, 0.8));
    if (zoomResetBtn) zoomResetBtn.addEventListener('mousedown', () => paintZoomInstance(instanceId, 'reset'));

    // Image menu
    const flipBtn = getBtn('paintFlipHoriz');
    const invertBtn = getBtn('paintInvert');
    const resizeBtn = getBtn('paintResize');

    if (flipBtn) flipBtn.addEventListener('mousedown', () => paintFlipRotateInstance(panel, instanceId));
    if (invertBtn) invertBtn.addEventListener('mousedown', () => paintInvertColorsInstance(panel, instanceId));
    if (resizeBtn) resizeBtn.addEventListener('mousedown', () => paintAttributesInstance(panel, instanceId));

    // Colors menu
    const editColorsBtn = getBtn('paintEditColors');
    if (editColorsBtn) editColorsBtn.addEventListener('mousedown', () => {
        closePaintMenusInstance(panel);
        const customColorInput = panel.querySelector('[data-original-id="paintCustomColor"]') || panel.querySelector('.paint-custom-color');
        if (customColorInput) customColorInput.click();
    });

    // Help menu
    const aboutBtn = getBtn('paintAbout');
    if (aboutBtn) aboutBtn.addEventListener('mousedown', () => {
        closePaintMenusInstance(panel);
        if (typeof window.showCustomAlert === 'function') {
            window.showCustomAlert(
                '<b>Drawing Tools:</b><br>' +
                'Pencil (P) \u2014 Pixel-precise drawing<br>' +
                'Brush (B) \u2014 Smooth, wide strokes<br>' +
                'Eraser (E) \u2014 Erase to background color<br>' +
                'Airbrush (A) \u2014 Spray paint effect<br>' +
                'Fill (F) \u2014 Flood fill an area<br>' +
                'Color Picker (I) \u2014 Pick color from canvas<br>' +
                'Magnifier (Z) \u2014 Click to zoom in/out<br><br>' +
                '<b>Shape Tools:</b><br>' +
                'Line (L) \u2014 Drag to draw straight lines<br>' +
                'Rectangle (R) \u2014 Drag to draw rectangles<br>' +
                'Ellipse (O) \u2014 Drag to draw ellipses<br>' +
                'Rounded Rectangle \u2014 Drag to draw rounded corners<br>' +
                'Polygon (G) \u2014 Click to add vertices, double-click to close<br>' +
                'Curve (C) \u2014 Drag a line, then click to set curve point<br><br>' +
                '<b>Other Tools:</b><br>' +
                'Text (T) \u2014 Click to add text at position<br>' +
                'Select \u2014 Drag to select area, then drag to move<br><br>' +
                '<b>Shortcuts:</b> Ctrl+Z Undo, Ctrl+Y Redo, Ctrl+N New, Ctrl+S Save',
                { title: 'Paint Help', icon: '\uD83C\uDFA8' }
            );
        } else {
            alert('Paint - A simple drawing application\n\nPart of Vellum OS for PWA and Web');
        }
    });

    // File input
    const fileInput = getBtn('paintFileInput');
    if (fileInput) {
        fileInput.addEventListener('change', (e) => handlePaintFileOpenInstance(e, panel, instanceId));
    }

    // Menu dropdown activation
    const menuBtns = panel.querySelectorAll('.paint-menu-btn');
    menuBtns.forEach(btn => {
        btn.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            const menuItem = btn.closest('.paint-menu-item');
            const wasActive = menuItem.classList.contains('active');
            closePaintMenusInstance(panel);
            if (!wasActive) {
                menuItem.classList.add('active');
            }
        });
    });

    // Close menus on click outside
    panel.addEventListener('mousedown', (e) => {
        if (!e.target.closest('.paint-menu-item')) {
            closePaintMenusInstance(panel);
        }
    });
}

/**
 * Close paint menus for instance
 */
function closePaintMenusInstance(panel) {
    const menuItems = panel.querySelectorAll('.paint-menu-item');
    menuItems.forEach(item => item.classList.remove('active'));
}

/**
 * Update paint colors UI for instance
 */
function updatePaintColorsInstance(panel, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const fgDisplay = panel.querySelector('[data-original-id="fgColorDisplay"]');
    const bgDisplay = panel.querySelector('[data-original-id="bgColorDisplay"]');

    if (fgDisplay) fgDisplay.style.backgroundColor = instance.state.fgColor;
    if (bgDisplay) bgDisplay.style.backgroundColor = instance.state.bgColor;
}

/**
 * Update paint tool selection UI for instance
 */
function updatePaintToolSelectionInstance(panel, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const toolBtns = panel.querySelectorAll('.paint-tool[data-tool]');
    toolBtns.forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-tool') === instance.state.tool);
    });
}

/**
 * Update canvas size display for instance
 */
function updateCanvasSizeDisplayInstance(panel, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const sizeEl = panel.querySelector('[data-original-id="paintCanvasSize"]');
    if (sizeEl && instance.canvas) {
        sizeEl.textContent = `${instance.canvas.width} x ${instance.canvas.height}`;
    }
}

/**
 * Update coordinates display for instance
 */
function updatePaintCoordsInstance(e, panel, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const coordsEl = panel.querySelector('[data-original-id="paintCoords"]');
    if (!coordsEl) return;

    const rect = instance.canvas.getBoundingClientRect();
    const x = Math.round(e.clientX - rect.left);
    const y = Math.round(e.clientY - rect.top);
    coordsEl.textContent = `${x}, ${y}`;
}

/**
 * Update paint title for instance
 */
function updatePaintTitleInstance(panel, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const headerTitle = panel.querySelector('.paint-header h3');
    if (!headerTitle) return;

    const fileName = instance.currentFile || 'Untitled';
    const modifiedMark = instance.modified ? '*' : '';
    headerTitle.innerHTML = `${renderIcon('paint', 'app-icon panel-title-icon')} ${modifiedMark}${fileName} - Paint`;

    // Update taskbar
    updatePaintTaskbarEntry(panel.id, instance.currentFile);
}

/**
 * Save undo state for paint instance
 */
function paintSaveUndoStateInstance(instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance || !instance.canvas || !instance.ctx) return;

    // Use WebP for smaller undo stack size (falls back to PNG if unsupported)
    const imageData = instance.canvas.toDataURL('image/webp', 0.92);
    instance.state.undoStack.push(imageData);
    if (instance.state.undoStack.length > 50) {
        instance.state.undoStack.shift();
    }
    instance.state.redoStack = [];
}

/**
 * Paint undo for instance
 */
function paintUndoInstance(instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance || instance.state.undoStack.length === 0) return;

    instance.state.redoStack.push(instance.canvas.toDataURL('image/webp', 0.92));
    const previous = instance.state.undoStack.pop();
    loadImageToCanvasInstance(previous, instanceId);
}

/**
 * Paint redo for instance
 */
function paintRedoInstance(instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance || instance.state.redoStack.length === 0) return;

    instance.state.undoStack.push(instance.canvas.toDataURL('image/webp', 0.92));
    const next = instance.state.redoStack.pop();
    loadImageToCanvasInstance(next, instanceId);
}

/**
 * Load image to canvas for instance
 */
function loadImageToCanvasInstance(dataUrl, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const img = new Image();
    img.onload = () => {
        instance.ctx.clearRect(0, 0, instance.canvas.width, instance.canvas.height);
        instance.ctx.drawImage(img, 0, 0);
    };
    img.src = dataUrl;
}

/**
 * Clear canvas for instance
 */
function paintClearInstance(instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    paintSaveUndoStateInstance(instanceId);
    instance.ctx.fillStyle = instance.state.bgColor;
    instance.ctx.fillRect(0, 0, instance.canvas.width, instance.canvas.height);
    instance.modified = true;
}

/**
 * Spray paint (airbrush) for instance - random dots in a radius
 */
function sprayPaintInstance(x, y, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;
    const ctx = instance.ctx;
    const radius = instance.state.brushSize * 3;
    const density = Math.floor(radius * 2);
    ctx.fillStyle = instance.state.fgColor;
    for (let i = 0; i < density; i++) {
        const angle = Math.random() * Math.PI * 2;
        const r = Math.random() * radius;
        const dx = x + r * Math.cos(angle);
        const dy = y + r * Math.sin(angle);
        ctx.fillRect(dx, dy, 1, 1);
    }
}

/**
 * Draw rounded rectangle helper
 */
function drawRoundRectPath(ctx, x, y, w, h, radius) {
    const r = Math.min(radius, Math.abs(w) / 2, Math.abs(h) / 2);
    const sx = w < 0 ? x + w : x;
    const sy = h < 0 ? y + h : y;
    const aw = Math.abs(w);
    const ah = Math.abs(h);
    ctx.beginPath();
    ctx.moveTo(sx + r, sy);
    ctx.lineTo(sx + aw - r, sy);
    ctx.arcTo(sx + aw, sy, sx + aw, sy + r, r);
    ctx.lineTo(sx + aw, sy + ah - r);
    ctx.arcTo(sx + aw, sy + ah, sx + aw - r, sy + ah, r);
    ctx.lineTo(sx + r, sy + ah);
    ctx.arcTo(sx, sy + ah, sx, sy + ah - r, r);
    ctx.lineTo(sx, sy + r);
    ctx.arcTo(sx, sy, sx + r, sy, r);
    ctx.closePath();
}

/**
 * Flip/Rotate dialog for instance
 */
function paintFlipRotateInstance(panel, instanceId) {
    closePaintMenusInstance(panel);
    const instance = getPaintInstance(instanceId);
    if (!instance) return;
    paintSaveUndoStateInstance(instanceId);

    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = instance.canvas.width;
    tempCanvas.height = instance.canvas.height;
    const tempCtx = tempCanvas.getContext('2d');
    tempCtx.translate(tempCanvas.width, 0);
    tempCtx.scale(-1, 1);
    tempCtx.drawImage(instance.canvas, 0, 0);
    instance.ctx.clearRect(0, 0, instance.canvas.width, instance.canvas.height);
    instance.ctx.drawImage(tempCanvas, 0, 0);
    instance.modified = true;
}

/**
 * Invert colors for instance
 */
function paintInvertColorsInstance(panel, instanceId) {
    closePaintMenusInstance(panel);
    const instance = getPaintInstance(instanceId);
    if (!instance) return;
    paintSaveUndoStateInstance(instanceId);

    const imageData = instance.ctx.getImageData(0, 0, instance.canvas.width, instance.canvas.height);
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
        data[i] = 255 - data[i];       // R
        data[i + 1] = 255 - data[i + 1]; // G
        data[i + 2] = 255 - data[i + 2]; // B
    }
    instance.ctx.putImageData(imageData, 0, 0);
    instance.modified = true;
}

/**
 * Attributes (resize) dialog for instance
 */
function paintAttributesInstance(panel, instanceId) {
    closePaintMenusInstance(panel);
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const newWidth = prompt('Width:', instance.canvas.width);
    if (!newWidth) return;
    const newHeight = prompt('Height:', instance.canvas.height);
    if (!newHeight) return;

    const w = parseInt(newWidth);
    const h = parseInt(newHeight);
    if (isNaN(w) || isNaN(h) || w < 1 || h < 1) return;

    paintSaveUndoStateInstance(instanceId);
    const imageData = instance.ctx.getImageData(0, 0, instance.canvas.width, instance.canvas.height);
    instance.canvas.width = w;
    instance.canvas.height = h;
    if (instance.previewCanvas) {
        instance.previewCanvas.width = w;
        instance.previewCanvas.height = h;
    }
    instance.ctx.fillStyle = instance.state.bgColor;
    instance.ctx.fillRect(0, 0, w, h);
    instance.ctx.putImageData(imageData, 0, 0);
    instance.modified = true;
    updateCanvasSizeDisplayInstance(panel, instanceId);
}

/**
 * Zoom canvas for instance
 */
function paintZoomInstance(instanceId, factor) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    if (factor === 'reset') {
        instance.state.zoom = 1;
    } else {
        instance.state.zoom = Math.max(0.25, Math.min(4, instance.state.zoom * factor));
    }

    // Apply zoom via CSS transform on canvas container
    const panel = document.getElementById(instance.panelId);
    if (panel) {
        const canvasContainer = panel.querySelector('.paint-canvas-container');
        if (canvasContainer) {
            const canvas = instance.canvas;
            const previewCanvas = instance.previewCanvas;
            if (canvas) {
                canvas.style.transform = `scale(${instance.state.zoom})`;
                canvas.style.transformOrigin = 'top left';
            }
            if (previewCanvas) {
                previewCanvas.style.transform = `scale(${instance.state.zoom})`;
                previewCanvas.style.transformOrigin = 'top left';
            }
        }
        // Update status bar with zoom level
        const zoomDisplay = panel.querySelector('[data-original-id="paintZoomLevel"]');
        if (zoomDisplay) {
            zoomDisplay.textContent = Math.round(instance.state.zoom * 100) + '%';
        }
    }
}

/**
 * Paint new for instance
 */
function paintNewInstance(panel, instanceId) {
    closePaintMenusInstance(panel);
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    if (instance.modified) {
        if (!confirm('Save changes to ' + (instance.currentFile || 'Untitled') + '?')) {
            // Continue without saving
        }
    }

    instance.state.undoStack = [];
    instance.state.redoStack = [];
    instance.ctx.fillStyle = '#ffffff';
    instance.ctx.fillRect(0, 0, instance.canvas.width, instance.canvas.height);
    paintSaveUndoStateInstance(instanceId);

    instance.currentFile = null;
    instance.modified = false;
    updatePaintTitleInstance(panel, instanceId);
}

async function paintOpenFileInstance(panel, instanceId) {
    closePaintMenusInstance(panel);
    if (typeof window.showStorageDialog === 'function') {
        var storageResult = await window.showStorageDialog({
            mode: 'open',
            title: 'Open Image',
            message: 'Choose where to open the image from.',
            fileDescription: 'Open an image file from your computer',
            homeDescription: 'Browse your Vellum OS home storage',
            serverDescription: 'Browse your server storage',
            binary: true,
            recentApp: 'paint'
        });
        if (!storageResult || !storageResult.loaded) return;
        try {
            await paintLoadImageFromStorageResult(panel, instanceId, storageResult);
        } catch (err) {
            alert('Open failed: ' + err.message);
        }
        return;
    }
    var source = await notepadAskSource(); // reuse same helper
    if (!source) return;
    if (source === 'server' && typeof window.showServerOpenDialog === 'function') {
        var result = await window.showServerOpenDialog({ binary: true, recentApp: 'paint' });
        if (result.loaded && result.content) {
            paintLoadBase64Image(panel, instanceId, result.content, result.filename, {
                destination: 'server',
                serverPath: result.path,
                canonicalPath: result.canonicalPath || ''
            });
        }
    } else if ((source === 'vfs' || source === 'home') && typeof window.showVfsOpenDialog === 'function') {
        var vfsResult = await window.showVfsOpenDialog({ recentApp: 'paint' });
        if (vfsResult.loaded && vfsResult.content) {
            var instance = getPaintInstance(instanceId);
            if (instance) {
                var imgVfs = new Image();
                imgVfs.onload = function() {
                    paintSaveUndoStateInstance(instanceId);
                    instance.ctx.fillStyle = '#ffffff';
                    instance.ctx.fillRect(0, 0, instance.canvas.width, instance.canvas.height);
                    instance.ctx.drawImage(imgVfs, 0, 0);
                    paintSaveUndoStateInstance(instanceId);
                    instance.currentFile = vfsResult.filename;
                    instance.modified = false;
                    updatePaintTitleInstance(panel, instanceId);
                    panel._paintLastSave = normalizeStorageSaveTarget({
                        destination: 'home',
                        vfsPath: vfsResult.path,
                        canonicalPath: vfsResult.canonicalPath || ''
                    });
                };
                if (vfsResult.content instanceof ArrayBuffer) {
                    var blob = new Blob([vfsResult.content]);
                    imgVfs.src = URL.createObjectURL(blob);
                } else {
                    var ext = (vfsResult.filename || '').toLowerCase().split('.').pop();
                    var mime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/webp';
                    imgVfs.src = 'data:' + mime + ';base64,' + btoa(String(vfsResult.content));
                }
            }
        }
    } else {
        var fileInput = panel.querySelector('[data-original-id="paintFileInput"]');
        if (fileInput) fileInput.click();
    }
}

function paintLoadBase64Image(panel, instanceId, base64Content, filename, sourceInfo) {
    var instance = getPaintInstance(instanceId);
    if (!instance) return;
    var img = new Image();
    img.onload = function() {
        paintSaveUndoStateInstance(instanceId);
        instance.ctx.fillStyle = '#ffffff';
        instance.ctx.fillRect(0, 0, instance.canvas.width, instance.canvas.height);
        instance.ctx.drawImage(img, 0, 0);
        paintSaveUndoStateInstance(instanceId);
        instance.currentFile = filename;
        instance.modified = false;
        updatePaintTitleInstance(panel, instanceId);
        panel._paintLastSave = normalizeStorageSaveTarget(sourceInfo);
    };
    // Guess mime from filename
    var ext = (filename || '').toLowerCase().split('.').pop();
    var mime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/webp';
    img.src = 'data:' + mime + ';base64,' + base64Content;
}

async function paintLoadImageFromStorageResult(panel, instanceId, result) {
    if (!result || !result.loaded) return false;
    var instance = getPaintInstance(instanceId);
    if (!instance) return false;
    var fileName = String(result.filename || result.displayPath || 'image').trim() || 'image';
    var ext = fileName.toLowerCase().split('.').pop();
    var mime = result.mimeType || (ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/webp');
    var imageBlob = result.blob || await convertBinaryContentToBlob(result.content, mime);
    if (!imageBlob) {
        throw new Error('Invalid image data received.');
    }
    var objectUrl = URL.createObjectURL(imageBlob);
    return await new Promise(function(resolve, reject) {
        var img = new Image();
        img.onload = function() {
            try {
                paintSaveUndoStateInstance(instanceId);
                instance.ctx.fillStyle = '#ffffff';
                instance.ctx.fillRect(0, 0, instance.canvas.width, instance.canvas.height);
                instance.ctx.drawImage(img, 0, 0);
                paintSaveUndoStateInstance(instanceId);
                instance.currentFile = fileName;
                instance.modified = false;
                updatePaintTitleInstance(panel, instanceId);
                panel._paintLastSave = normalizeStorageSaveTarget(
                    result.source === 'server'
                        ? { destination: 'server', serverPath: getStorageDialogBackendPath(result), canonicalPath: result.canonicalPath || '' }
                        : (result.source === 'home'
                            ? { destination: 'home', vfsPath: getStorageDialogBackendPath(result), canonicalPath: result.canonicalPath || '' }
                            : null)
                );
                URL.revokeObjectURL(objectUrl);
                resolve(true);
            } catch (drawErr) {
                URL.revokeObjectURL(objectUrl);
                reject(drawErr);
            }
        };
        img.onerror = function() {
            URL.revokeObjectURL(objectUrl);
            reject(new Error('Failed to decode image.'));
        };
        img.src = objectUrl;
    });
}

function handlePaintFileOpenInstance(e, panel, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
        const img = new Image();
        img.onload = () => {
            paintSaveUndoStateInstance(instanceId);
            instance.ctx.fillStyle = '#ffffff';
            instance.ctx.fillRect(0, 0, instance.canvas.width, instance.canvas.height);
            instance.ctx.drawImage(img, 0, 0);
            paintSaveUndoStateInstance(instanceId);
            instance.currentFile = file.name;
            instance.modified = false;
            updatePaintTitleInstance(panel, instanceId);
            panel._paintLastSave = null;
        };
        img.src = evt.target.result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
}

// Paint Save — quick-save if previous save exists, otherwise Save As
async function paintSaveFileInstance(panel, instanceId) {
    closePaintMenusInstance(panel);
    var instance = getPaintInstance(instanceId);
    if (!instance) return;

    // Quick-save if we have a previous save
    if (panel._paintLastSave) {
        await paintQuickSaveInstance(panel, instanceId);
        return;
    }

    // No previous save — fall through to Save As
    paintSaveAsInstance(panel, instanceId);
}

// Paint Save As — always shows full dialog
async function paintSaveAsInstance(panel, instanceId) {
    closePaintMenusInstance(panel);
    var instance = getPaintInstance(instanceId);
    if (!instance) return;

    if (typeof window.showStorageDialog === 'function') {
        var currentNameViaStorage = instance.currentFile || 'untitled.webp';
        var fmtViaStorage = paintGetMimeAndQuality(currentNameViaStorage);
        var blobViaStorage = await new Promise(function(resolve, reject) {
            try {
                instance.canvas.toBlob(function(b) {
                    if (b) resolve(b);
                    else reject(new Error('Failed to encode image.'));
                }, fmtViaStorage.mime, fmtViaStorage.quality);
            } catch (e) {
                reject(e);
            }
        });
        var storageResult = await window.showStorageDialog({
            mode: 'save',
            title: 'Save Image',
            message: 'Choose where to save the image.',
            defaultFilename: currentNameViaStorage,
            content: blobViaStorage,
            rawBinary: true,
            noCompress: true,
            mimeType: fmtViaStorage.mime,
            recentApp: 'paint',
            allowDownload: true,
            allowHome: true,
            allowServer: true
        });
        if (!storageResult || !storageResult.saved) return;
        var savedNameViaStorage = String(storageResult.filename || storageResult.displayPath || currentNameViaStorage).split('/').pop() || currentNameViaStorage;
        instance.currentFile = savedNameViaStorage;
        instance.modified = false;
        updatePaintTitleInstance(panel, instanceId);
        if (storageResult.destination === 'server') {
            panel._paintLastSave = normalizeStorageSaveTarget({ destination: 'server', serverPath: getStorageDialogBackendPath(storageResult), canonicalPath: storageResult.canonicalPath || '' });
        } else if (storageResult.destination === 'home') {
            panel._paintLastSave = normalizeStorageSaveTarget({ destination: 'home', vfsPath: getStorageDialogBackendPath(storageResult), canonicalPath: storageResult.canonicalPath || '' });
        } else {
            panel._paintLastSave = { destination: 'file', downloadFilename: savedNameViaStorage };
        }
        return;
    }

    var dest = await notepadAskDestination(); // reuse helper
    if (!dest) return;

    var currentName = instance.currentFile || 'untitled.webp';

    if (dest === 'server' && typeof window.showServerSaveDialog === 'function') {
        await paintServerSaveInstance(panel, instanceId, currentName);
    } else if ((dest === 'vfs' || dest === 'home') && typeof window.showVfsSaveDialog === 'function') {
        await paintVfsSaveInstance(panel, instanceId, currentName);
    } else {
        paintDownloadInstance(panel, instanceId, currentName);
    }
}

function paintGetMimeAndQuality(filename) {
    var lowerName = (filename || '').toLowerCase();
    if (lowerName.endsWith('.png')) return { mime: 'image/png', quality: undefined };
    if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return { mime: 'image/jpeg', quality: 0.92 };
    return { mime: 'image/webp', quality: 0.92 };
}

function paintDownloadInstance(panel, instanceId, suggestedName) {
    var instance = getPaintInstance(instanceId);
    if (!instance) return;

    var fileName = prompt('Save as:', suggestedName);
    if (!fileName) return;

    var fmt = paintGetMimeAndQuality(fileName);
    instance.canvas.toBlob(function(blob) {
        if (typeof window.saveFileLocally === 'function') {
            window.saveFileLocally(fileName, blob);
        } else {
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }
        instance.currentFile = fileName;
        instance.modified = false;
        updatePaintTitleInstance(panel, instanceId);
        panel._paintLastSave = { destination: 'file', downloadFilename: fileName };
    }, fmt.mime, fmt.quality);
}

async function paintServerSaveInstance(panel, instanceId, defaultFilename) {
    var instance = getPaintInstance(instanceId);
    if (!instance) return;
    var fmt = paintGetMimeAndQuality(defaultFilename);
    var blob = await new Promise(function(resolve, reject) {
        try {
            instance.canvas.toBlob(function(b) {
                if (b) resolve(b);
                else reject(new Error('Failed to encode image for upload.'));
            }, fmt.mime, fmt.quality);
        } catch (e) {
            reject(e);
        }
    });
    var result = await window.showServerSaveDialog(defaultFilename, blob, { rawBinary: true, noCompress: true, recentApp: 'paint' });
    if (result.saved) {
        var savedName = result.path.split('/').pop();
        instance.currentFile = savedName;
        instance.modified = false;
        updatePaintTitleInstance(panel, instanceId);
        panel._paintLastSave = normalizeStorageSaveTarget({ destination: 'server', serverPath: result.path, canonicalPath: result.canonicalPath || '' });
    }
}

async function paintVfsSaveInstance(panel, instanceId, defaultFilename) {
    var instance = getPaintInstance(instanceId);
    if (!instance) return;
    var fmt = paintGetMimeAndQuality(defaultFilename);
    var blob = await new Promise(function(resolve, reject) {
        try {
            instance.canvas.toBlob(function(b) {
                if (b) resolve(b);
                else reject(new Error('Failed to encode image.'));
            }, fmt.mime, fmt.quality);
        } catch (e) {
            reject(e);
        }
    });
    var arrayBuffer = await blob.arrayBuffer();
    var result = await window.showVfsSaveDialog(defaultFilename, arrayBuffer, { recentApp: 'paint', mimeType: fmt.mime });
    if (result.saved) {
        var savedName = result.path.split('/').pop();
        instance.currentFile = savedName;
        instance.modified = false;
        updatePaintTitleInstance(panel, instanceId);
        panel._paintLastSave = normalizeStorageSaveTarget({ destination: 'home', vfsPath: result.path, canonicalPath: result.canonicalPath || '' });
    }
}

async function paintQuickSaveInstance(panel, instanceId) {
    var instance = getPaintInstance(instanceId);
    if (!instance) return;
    var s = normalizeStorageSaveTarget(panel._paintLastSave) || panel._paintLastSave;
    panel._paintLastSave = s;
    try {
        if (s.destination === 'server') {
            var fmt = paintGetMimeAndQuality(s.serverPath);
            var blob = await new Promise(function(resolve, reject) {
                try {
                    instance.canvas.toBlob(function(b) {
                        if (b) resolve(b);
                        else reject(new Error('Failed to encode image for upload.'));
                    }, fmt.mime, fmt.quality);
                } catch (e) {
                    reject(e);
                }
            });
            await window.silentServerSave(s.serverPath, blob, false, { rawBinary: true, recentApp: 'paint' });
            instance.modified = false;
            updatePaintTitleInstance(panel, instanceId);
        } else if (s.destination === 'vfs' || s.destination === 'home') {
            var fmtVfs = paintGetMimeAndQuality(s.vfsPath);
            var blobVfs = await new Promise(function(resolve, reject) {
                try {
                    instance.canvas.toBlob(function(b) {
                        if (b) resolve(b);
                        else reject(new Error('Failed to encode image.'));
                    }, fmtVfs.mime, fmtVfs.quality);
                } catch (e) {
                    reject(e);
                }
            });
            var arrayBuf = await blobVfs.arrayBuffer();
            await window.silentVfsSave(s.vfsPath, arrayBuf, { appId: 'paint', mimeType: fmtVfs.mime });
            instance.modified = false;
            updatePaintTitleInstance(panel, instanceId);
        } else {
            // Re-download with same filename (no prompt)
            var fmt2 = paintGetMimeAndQuality(s.downloadFilename);
            instance.canvas.toBlob(function(blob) {
                var url = URL.createObjectURL(blob);
                var a = document.createElement('a');
                a.href = url;
                a.download = s.downloadFilename;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
                instance.modified = false;
                updatePaintTitleInstance(panel, instanceId);
            }, fmt2.mime, fmt2.quality);
        }
    } catch (err) {
        alert('Save failed: ' + err.message);
        panel._paintLastSave = null;
    }
}

/**
 * Get mouse position for paint instance
 */
function getPaintMousePosInstance(e, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return { x: 0, y: 0 };

    const rect = instance.canvas.getBoundingClientRect();
    const zoom = instance.state.zoom || 1;
    return {
        x: (e.clientX - rect.left) / zoom,
        y: (e.clientY - rect.top) / zoom
    };
}

/**
 * Start drawing for paint instance
 */
function paintStartDrawInstance(e, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;
    // Ignore right-click and middle-click — only left button draws
    if (e.button !== 0) return;

    // Commit any active text overlay (unless clicking on the overlay itself)
    if (instance._textOverlay && !instance._textOverlay.overlay.contains(e.target)) {
        commitPaintTextOverlay(instanceId);
    }

    const pos = getPaintMousePosInstance(e, instanceId);
    instance.state.lastX = pos.x;
    instance.state.lastY = pos.y;
    instance.state.startX = pos.x;
    instance.state.startY = pos.y;

    if (instance.state.tool === 'fill') {
        paintSaveUndoStateInstance(instanceId);
        floodFillInstance(Math.floor(pos.x), Math.floor(pos.y), instance.state.fgColor, instanceId);
        instance.modified = true;
    } else if (instance.state.tool === 'picker') {
        pickColorInstance(pos.x, pos.y, instanceId);
    } else if (instance.state.tool === 'magnifier') {
        // Cycle zoom: 1x -> 2x -> 4x -> 1x
        const z = instance.state.zoom || 1;
        paintZoomInstance(instanceId, z >= 4 ? 'reset' : 2);
    } else if (instance.state.tool === 'text') {
        showPaintTextOverlay(instanceId, pos.x, pos.y);
        return;
    } else if (instance.state.tool === 'polygon') {
        var state = instance.state;
        if (!state.isPolygonMode) {
            paintSaveUndoStateInstance(instanceId);
            state.isPolygonMode = true;
            state.polygonPoints = [{ x: pos.x, y: pos.y }];
        } else {
            var pts = state.polygonPoints;
            var last = pts[pts.length - 1];
            instance.ctx.beginPath();
            instance.ctx.moveTo(last.x, last.y);
            instance.ctx.lineTo(pos.x, pos.y);
            instance.ctx.strokeStyle = state.fgColor;
            instance.ctx.lineWidth = state.brushSize;
            instance.ctx.lineCap = 'round';
            instance.ctx.stroke();
            pts.push({ x: pos.x, y: pos.y });
        }
        return;
    } else if (instance.state.tool === 'curve' && instance.state.curveStep === 1) {
        // Second click: place control point and draw bezier
        var state = instance.state;
        var cs = state.curveStart, ce = state.curveEnd;
        instance.ctx.beginPath();
        instance.ctx.moveTo(cs.x, cs.y);
        instance.ctx.quadraticCurveTo(pos.x, pos.y, ce.x, ce.y);
        instance.ctx.strokeStyle = state.fgColor;
        instance.ctx.lineWidth = state.brushSize;
        instance.ctx.lineCap = 'round';
        instance.ctx.stroke();
        state.curveStep = 0;
        state.curveStart = null;
        state.curveEnd = null;
        instance.modified = true;
        debouncedPaintSave();
        clearPreviewCanvasInstance(instanceId);
        return;
    } else if (instance.state.tool === 'rectselect' || instance.state.tool === 'freeselect') {
        var state = instance.state;
        // If pending paste placement mode, click places the selection at cursor
        if (state.selection && state.selection.pendingPaste) {
            var ppSel = state.selection;
            ppSel.x = Math.round(pos.x - ppSel.width / 2);
            ppSel.y = Math.round(pos.y - ppSel.height / 2);
            ppSel.pendingPaste = false;
            drawSelectionOutlineInstance(instanceId);
            return;
        }
        // If we have an existing selection, check if click is inside it
        if (state.selection) {
            var sel = state.selection;
            if (pos.x >= sel.x && pos.x <= sel.x + sel.width && pos.y >= sel.y && pos.y <= sel.y + sel.height) {
                // Lift selection from canvas if not already lifted
                liftSelectionInstance(instanceId);
                // Start moving selection
                state.isMovingSelection = true;
                state.selMoveOffsetX = pos.x - sel.x;
                state.selMoveOffsetY = pos.y - sel.y;
                state.isDrawing = true;
                return;
            } else {
                // Click outside - commit selection
                commitSelectionInstance(instanceId);
                clearPreviewCanvasInstance(instanceId);
            }
        }
        // Start new selection drag
        paintSaveUndoStateInstance(instanceId);
        state.isDrawing = true;
        instance.modified = true;
        if (state.tool === 'freeselect') {
            state.freeSelectPoints = [{ x: pos.x, y: pos.y }];
        }
        return;
    } else {
        paintSaveUndoStateInstance(instanceId);
        instance.state.isDrawing = true;
        instance.modified = true;

        if (instance.state.tool === 'pencil' || instance.state.tool === 'brush' || instance.state.tool === 'eraser') {
            var dotSize = instance.state.tool === 'brush' ? instance.state.brushSize * 3 : instance.state.brushSize;
            instance.ctx.beginPath();
            instance.ctx.arc(pos.x, pos.y, dotSize / 2, 0, Math.PI * 2);
            instance.ctx.fillStyle = instance.state.tool === 'eraser' ? instance.state.bgColor : instance.state.fgColor;
            instance.ctx.fill();
        } else if (instance.state.tool === 'airbrush') {
            sprayPaintInstance(pos.x, pos.y, instanceId);
        }
    }

    clearPreviewCanvasInstance(instanceId);
}

/**
 * Continue drawing for paint instance
 */
function paintDrawInstance(e, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    // Pending paste placement mode: selection follows cursor without needing mousedown
    if (instance.state.selection && instance.state.selection.pendingPaste) {
        var ppPos = getPaintMousePosInstance(e, instanceId);
        var ppSel = instance.state.selection;
        ppSel.x = Math.round(ppPos.x - ppSel.width / 2);
        ppSel.y = Math.round(ppPos.y - ppSel.height / 2);
        clearPreviewCanvasInstance(instanceId);
        drawImageDataComposited(instance.previewCtx, ppSel.imageData, ppSel.x, ppSel.y);
        instance.previewCtx.setLineDash([4, 4]);
        instance.previewCtx.strokeStyle = '#000000';
        instance.previewCtx.lineWidth = 1;
        instance.previewCtx.strokeRect(ppSel.x, ppSel.y, ppSel.width, ppSel.height);
        instance.previewCtx.setLineDash([]);
        return;
    }

    if (!instance.state.isDrawing) return;

    const pos = getPaintMousePosInstance(e, instanceId);
    const state = instance.state;
    const ctx = instance.ctx;

    if (state.tool === 'pencil') {
        ctx.beginPath();
        ctx.moveTo(state.lastX, state.lastY);
        ctx.lineTo(pos.x, pos.y);
        ctx.strokeStyle = state.fgColor;
        ctx.lineWidth = state.brushSize;
        ctx.lineCap = 'square';
        ctx.lineJoin = 'miter';
        ctx.stroke();
    } else if (state.tool === 'brush') {
        ctx.beginPath();
        ctx.moveTo(state.lastX, state.lastY);
        ctx.lineTo(pos.x, pos.y);
        ctx.strokeStyle = state.fgColor;
        ctx.lineWidth = state.brushSize * 3;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
    } else if (state.tool === 'eraser') {
        ctx.beginPath();
        ctx.moveTo(state.lastX, state.lastY);
        ctx.lineTo(pos.x, pos.y);
        ctx.strokeStyle = state.bgColor;
        ctx.lineWidth = state.brushSize;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
    } else if (state.tool === 'airbrush') {
        sprayPaintInstance(pos.x, pos.y, instanceId);
    } else if ((state.tool === 'rectselect' || state.tool === 'freeselect') && state.isMovingSelection && state.selection) {
        // Move selection: redraw preview with selection at new position
        var sel = state.selection;
        var newX = pos.x - state.selMoveOffsetX;
        var newY = pos.y - state.selMoveOffsetY;
        clearPreviewCanvasInstance(instanceId);
        drawImageDataComposited(instance.previewCtx, sel.imageData, Math.round(newX), Math.round(newY));
        // Draw dashed outline at new position
        instance.previewCtx.setLineDash([4, 4]);
        instance.previewCtx.strokeStyle = '#000000';
        instance.previewCtx.lineWidth = 1;
        instance.previewCtx.strokeRect(Math.round(newX), Math.round(newY), sel.width, sel.height);
        instance.previewCtx.setLineDash([]);
    } else if (state.tool === 'freeselect' && !state.isMovingSelection && state.freeSelectPoints) {
        // Collect lasso points and draw path on preview canvas
        state.freeSelectPoints.push({ x: pos.x, y: pos.y });
        clearPreviewCanvasInstance(instanceId);
        var pCtx = instance.previewCtx;
        var pts = state.freeSelectPoints;
        pCtx.beginPath();
        pCtx.moveTo(pts[0].x, pts[0].y);
        for (var fi = 1; fi < pts.length; fi++) {
            pCtx.lineTo(pts[fi].x, pts[fi].y);
        }
        // Draw closing line back to start
        pCtx.lineTo(pts[0].x, pts[0].y);
        pCtx.setLineDash([4, 4]);
        pCtx.strokeStyle = '#000000';
        pCtx.lineWidth = 1;
        pCtx.stroke();
        pCtx.setLineDash([]);
    }

    state.lastX = pos.x;
    state.lastY = pos.y;
}

/**
 * End drawing for paint instance
 */
function paintEndDrawInstance(e, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const state = instance.state;

    if (state.isDrawing) {
        const pos = getPaintMousePosInstance(e, instanceId);
        const ctx = instance.ctx;

        // Draw final shape if it's a shape tool
        if (state.tool === 'line') {
            ctx.beginPath();
            ctx.moveTo(state.startX, state.startY);
            ctx.lineTo(pos.x, pos.y);
            ctx.strokeStyle = state.fgColor;
            ctx.lineWidth = state.brushSize;
            ctx.stroke();
        } else if (state.tool === 'rect') {
            ctx.strokeStyle = state.fgColor;
            ctx.lineWidth = state.brushSize;
            ctx.strokeRect(state.startX, state.startY, pos.x - state.startX, pos.y - state.startY);
        } else if (state.tool === 'filledRect') {
            ctx.fillStyle = state.fgColor;
            ctx.fillRect(state.startX, state.startY, pos.x - state.startX, pos.y - state.startY);
        } else if (state.tool === 'ellipse') {
            drawEllipseInstance(ctx, state.startX, state.startY, pos.x, pos.y, state.fgColor, state.brushSize, false);
        } else if (state.tool === 'filledEllipse') {
            drawEllipseInstance(ctx, state.startX, state.startY, pos.x, pos.y, state.fgColor, state.brushSize, true);
        } else if (state.tool === 'roundrect') {
            ctx.strokeStyle = state.fgColor;
            ctx.lineWidth = state.brushSize;
            drawRoundRectPath(ctx, state.startX, state.startY, pos.x - state.startX, pos.y - state.startY, 10);
            ctx.stroke();
        } else if (state.tool === 'curve') {
            // First step: draw line, store endpoints, wait for control point click
            state.curveStart = { x: state.startX, y: state.startY };
            state.curveEnd = { x: pos.x, y: pos.y };
            state.curveStep = 1;
            state.isDrawing = false;
            // Draw temporary line on preview canvas
            var pCtx = instance.previewCtx;
            if (pCtx) {
                clearPreviewCanvasInstance(instanceId);
                pCtx.beginPath();
                pCtx.moveTo(state.startX, state.startY);
                pCtx.lineTo(pos.x, pos.y);
                pCtx.strokeStyle = state.fgColor;
                pCtx.lineWidth = state.brushSize;
                pCtx.lineCap = 'round';
                pCtx.stroke();
            }
            return;
        } else if (state.tool === 'rectselect' || state.tool === 'freeselect') {
            if (state.isMovingSelection) {
                // Finished moving selection - update position (stays floating)
                var sel = state.selection;
                if (sel && sel.imageData) {
                    var newX = pos.x - state.selMoveOffsetX;
                    var newY = pos.y - state.selMoveOffsetY;
                    sel.x = Math.round(newX);
                    sel.y = Math.round(newY);
                }
                state.isMovingSelection = false;
                state.isDrawing = false;
                drawSelectionOutlineInstance(instanceId);
                instance.modified = true;
                debouncedPaintSave();
                return;
            }

            if (state.tool === 'freeselect' && state.freeSelectPoints && state.freeSelectPoints.length > 2) {
                // Freeform select: extract pixels inside the lasso path
                var pts = state.freeSelectPoints;
                // Compute bounding box
                var minX = pts[0].x, minY = pts[0].y, maxX = pts[0].x, maxY = pts[0].y;
                for (var fi = 1; fi < pts.length; fi++) {
                    if (pts[fi].x < minX) minX = pts[fi].x;
                    if (pts[fi].y < minY) minY = pts[fi].y;
                    if (pts[fi].x > maxX) maxX = pts[fi].x;
                    if (pts[fi].y > maxY) maxY = pts[fi].y;
                }
                var bx = Math.max(0, Math.floor(minX));
                var by = Math.max(0, Math.floor(minY));
                var bw = Math.min(instance.canvas.width, Math.ceil(maxX)) - bx;
                var bh = Math.min(instance.canvas.height, Math.ceil(maxY)) - by;
                if (bw > 1 && bh > 1) {
                    // Create filled polygon mask on temp canvas
                    var maskCanvas = document.createElement('canvas');
                    maskCanvas.width = bw;
                    maskCanvas.height = bh;
                    var maskCtx = maskCanvas.getContext('2d');
                    maskCtx.fillStyle = '#fff';
                    maskCtx.beginPath();
                    maskCtx.moveTo(pts[0].x - bx, pts[0].y - by);
                    for (var fi2 = 1; fi2 < pts.length; fi2++) {
                        maskCtx.lineTo(pts[fi2].x - bx, pts[fi2].y - by);
                    }
                    maskCtx.closePath();
                    maskCtx.fill();
                    var maskPixels = maskCtx.getImageData(0, 0, bw, bh).data;

                    // Get original pixels and create clipped copy
                    var origData = ctx.getImageData(bx, by, bw, bh);
                    var clippedArr = new Uint8ClampedArray(origData.data);
                    // Parse bgColor for clearing
                    var bgRgb = hexToRgb(state.bgColor);
                    var origPx = origData.data;
                    for (var pi = 0; pi < clippedArr.length; pi += 4) {
                        if (maskPixels[pi + 3] > 0) {
                            // Inside polygon: keep in clipped, clear in original
                            origPx[pi] = bgRgb.r;
                            origPx[pi + 1] = bgRgb.g;
                            origPx[pi + 2] = bgRgb.b;
                            origPx[pi + 3] = 255;
                        } else {
                            // Outside polygon: make transparent in clipped
                            clippedArr[pi + 3] = 0;
                        }
                    }
                    var clippedData = new ImageData(clippedArr, bw, bh);
                    // Store the cleared version for when selection gets lifted
                    var clearedData = new ImageData(new Uint8ClampedArray(origPx), bw, bh);

                    state.selection = {
                        x: bx, y: by, width: bw, height: bh,
                        imageData: clippedData,
                        clearedData: clearedData,
                        lifted: false
                    };
                    // Auto-copy to clipboard so paste works immediately
                    instance._clipboard = {
                        imageData: cloneImageData(clippedData),
                        width: bw, height: bh
                    };
                    // Draw selection on preview
                    drawSelectionOutlineInstance(instanceId);
                }
                state.freeSelectPoints = [];
                state.isDrawing = false;
                return;
            }

            // Finished drawing new selection rectangle (rectselect)
            var x = Math.min(state.startX, pos.x);
            var y = Math.min(state.startY, pos.y);
            var w = Math.abs(pos.x - state.startX);
            var h = Math.abs(pos.y - state.startY);
            if (w > 1 && h > 1) {
                var rx = Math.round(x), ry = Math.round(y), rw = Math.round(w), rh = Math.round(h);
                var selImgData = ctx.getImageData(rx, ry, rw, rh);
                state.selection = {
                    x: rx, y: ry, width: rw, height: rh,
                    imageData: selImgData,
                    lifted: false
                };
                // Auto-copy to clipboard so paste works immediately
                instance._clipboard = {
                    imageData: cloneImageData(selImgData),
                    width: rw, height: rh
                };
                // Draw selection outline on preview canvas (content stays on canvas until moved)
                drawSelectionOutlineInstance(instanceId);
            }
            state.isDrawing = false;
            return;
        }

        state.isDrawing = false;

        // Save undo state and mark as modified
        paintSaveUndoStateInstance(instanceId);
        instance.modified = true;

        // Debounced save of all instances (saves 2 seconds after last draw)
        debouncedPaintSave();
    }

    // Only clear preview if there's no active selection (selection uses preview canvas)
    if (!state.selection) {
        clearPreviewCanvasInstance(instanceId);
    }
}

// Debounced save for paint instances
let paintSaveTimeout = null;
function debouncedPaintSave() {
    clearTimeout(paintSaveTimeout);
    paintSaveTimeout = setTimeout(() => {
        if (paintInstances.size > 0) {
            saveAllPaintInstances();
        }
    }, 2000);
}

/**
 * Draw ellipse for instance
 */
function drawEllipseInstance(ctx, x1, y1, x2, y2, color, lineWidth, filled) {
    const centerX = (x1 + x2) / 2;
    const centerY = (y1 + y2) / 2;
    const radiusX = Math.abs(x2 - x1) / 2;
    const radiusY = Math.abs(y2 - y1) / 2;

    ctx.beginPath();
    ctx.ellipse(centerX, centerY, radiusX, radiusY, 0, 0, Math.PI * 2);

    if (filled) {
        ctx.fillStyle = color;
        ctx.fill();
    } else {
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
    }
}

/**
 * Clear preview canvas for instance
 */
function clearPreviewCanvasInstance(instanceId) {
    const instance = getPaintInstance(instanceId);
    if (instance && instance.previewCtx && instance.previewCanvas) {
        instance.previewCtx.clearRect(0, 0, instance.previewCanvas.width, instance.previewCanvas.height);
    }
}

/**
 * Draw ImageData onto a canvas context with alpha compositing.
 * Unlike putImageData (which does raw pixel replacement), this
 * uses drawImage from a temp canvas so transparent pixels don't
 * overwrite the destination — needed for freeform selections.
 */
/**
 * Deep-copy an ImageData object so clipboard and selection don't share references.
 */
function cloneImageData(src) {
    return new ImageData(new Uint8ClampedArray(src.data), src.width, src.height);
}

function drawImageDataComposited(destCtx, imageData, x, y) {
    var tc = document.createElement('canvas');
    tc.width = imageData.width;
    tc.height = imageData.height;
    var tctx = tc.getContext('2d');
    tctx.putImageData(imageData, 0, 0);
    destCtx.drawImage(tc, x, y);
}

/**
 * Draw dashed selection outline on preview canvas
 */
function drawSelectionOutlineInstance(instanceId) {
    var instance = getPaintInstance(instanceId);
    if (!instance || !instance.state.selection) return;
    var sel = instance.state.selection;
    var pCtx = instance.previewCtx;
    if (!pCtx) return;
    clearPreviewCanvasInstance(instanceId);
    // Only draw imageData on preview if selection is lifted (floating off canvas)
    if (sel.lifted && sel.imageData) {
        drawImageDataComposited(pCtx, sel.imageData, sel.x, sel.y);
    }
    // Draw dashed outline
    pCtx.setLineDash([4, 4]);
    pCtx.strokeStyle = '#000000';
    pCtx.lineWidth = 1;
    pCtx.strokeRect(sel.x, sel.y, sel.width, sel.height);
    pCtx.setLineDash([]);
}

/**
 * Commit selection back to main canvas
 */
function commitSelectionInstance(instanceId) {
    var instance = getPaintInstance(instanceId);
    if (!instance || !instance.state.selection) return;
    var sel = instance.state.selection;
    // Only draw back if selection was lifted (floating off canvas)
    if (sel.lifted && sel.imageData) {
        drawImageDataComposited(instance.ctx, sel.imageData, sel.x, sel.y);
    }
    instance.state.selection = null;
    instance.state.isMovingSelection = false;
    clearPreviewCanvasInstance(instanceId);
    instance.modified = true;
    debouncedPaintSave();
}

/**
 * Lift selection from canvas (cut it out) so it becomes a floating selection.
 */
function liftSelectionInstance(instanceId) {
    var instance = getPaintInstance(instanceId);
    if (!instance || !instance.state.selection) return;
    var sel = instance.state.selection;
    if (sel.lifted) return; // already lifted
    paintSaveUndoStateInstance(instanceId);
    if (sel.clearedData) {
        // Freeselect: use pre-computed cleared data
        instance.ctx.putImageData(sel.clearedData, sel.x, sel.y);
        sel.clearedData = null; // free memory
    } else {
        // Rectselect: simple fill
        instance.ctx.fillStyle = instance.state.bgColor;
        instance.ctx.fillRect(sel.x, sel.y, sel.width, sel.height);
    }
    sel.lifted = true;
}

/**
 * Show text editing overlay on paint canvas
 */
function showPaintTextOverlay(instanceId, canvasX, canvasY) {
    var instance = getPaintInstance(instanceId);
    if (!instance) return;
    var panel = document.getElementById(instance.panelId);
    if (!panel) return;

    // Commit any existing text overlay first
    commitPaintTextOverlay(instanceId);

    var wrapper = panel.querySelector('.paint-canvas-wrapper');
    if (!wrapper) return;

    var zoom = instance.state.zoom || 1;

    // Create overlay container
    var overlay = document.createElement('div');
    overlay.className = 'paint-text-overlay';
    overlay.style.left = (canvasX * zoom) + 'px';
    overlay.style.top = (canvasY * zoom) + 'px';

    // Toolbar
    var toolbar = document.createElement('div');
    toolbar.className = 'paint-text-toolbar';

    // Font select
    var fontSel = document.createElement('select');
    fontSel.className = 'paint-text-font';
    var fonts = ['sans-serif', 'serif', 'monospace', 'Arial', 'Times New Roman', 'Courier New', 'Georgia', 'Verdana', 'Impact', 'Comic Sans MS'];
    fonts.forEach(function(f) {
        var opt = document.createElement('option');
        opt.value = f;
        opt.textContent = f;
        fontSel.appendChild(opt);
    });

    // Size select
    var sizeSel = document.createElement('select');
    sizeSel.className = 'paint-text-size';
    [8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 64, 72].forEach(function(s) {
        var opt = document.createElement('option');
        opt.value = s;
        opt.textContent = s + 'px';
        if (s === 16) opt.selected = true;
        sizeSel.appendChild(opt);
    });

    // Bold button
    var boldBtn = document.createElement('button');
    boldBtn.className = 'paint-text-btn';
    boldBtn.textContent = 'B';
    boldBtn.style.fontWeight = 'bold';
    boldBtn.title = 'Bold';
    boldBtn.addEventListener('click', function() {
        boldBtn.classList.toggle('active');
        updateTextareaStyle();
    });

    // Italic button
    var italicBtn = document.createElement('button');
    italicBtn.className = 'paint-text-btn';
    italicBtn.textContent = 'I';
    italicBtn.style.fontStyle = 'italic';
    italicBtn.title = 'Italic';
    italicBtn.addEventListener('click', function() {
        italicBtn.classList.toggle('active');
        updateTextareaStyle();
    });

    toolbar.appendChild(fontSel);
    toolbar.appendChild(sizeSel);
    toolbar.appendChild(boldBtn);
    toolbar.appendChild(italicBtn);

    // Text area
    var textarea = document.createElement('textarea');
    textarea.className = 'paint-text-input';
    textarea.rows = 3;
    textarea.cols = 20;
    textarea.placeholder = 'Type text here...';
    textarea.style.color = instance.state.fgColor;

    function updateTextareaStyle() {
        var font = fontSel.value;
        var size = parseInt(sizeSel.value);
        var weight = boldBtn.classList.contains('active') ? 'bold' : 'normal';
        var style = italicBtn.classList.contains('active') ? 'italic' : 'normal';
        textarea.style.fontFamily = font;
        textarea.style.fontSize = size + 'px';
        textarea.style.fontWeight = weight;
        textarea.style.fontStyle = style;
    }

    fontSel.addEventListener('change', updateTextareaStyle);
    sizeSel.addEventListener('change', updateTextareaStyle);
    updateTextareaStyle();

    overlay.appendChild(toolbar);
    overlay.appendChild(textarea);

    // Make overlay draggable via toolbar
    var isDragging = false, dragOffX = 0, dragOffY = 0;
    toolbar.addEventListener('mousedown', function(ev) {
        if (ev.target === toolbar) {
            isDragging = true;
            dragOffX = ev.clientX - overlay.offsetLeft;
            dragOffY = ev.clientY - overlay.offsetTop;
            ev.preventDefault();
        }
    });
    document.addEventListener('mousemove', function onMove(ev) {
        if (isDragging) {
            overlay.style.left = (ev.clientX - dragOffX) + 'px';
            overlay.style.top = (ev.clientY - dragOffY) + 'px';
        }
    });
    document.addEventListener('mouseup', function onUp() {
        isDragging = false;
    });

    wrapper.appendChild(overlay);
    instance._textOverlay = {
        overlay: overlay,
        textarea: textarea,
        fontSel: fontSel,
        sizeSel: sizeSel,
        boldBtn: boldBtn,
        italicBtn: italicBtn,
        canvasX: canvasX,
        canvasY: canvasY
    };

    setTimeout(function() { textarea.focus(); }, 50);
}

/**
 * Commit text overlay content to canvas and remove overlay
 */
function commitPaintTextOverlay(instanceId) {
    var instance = getPaintInstance(instanceId);
    if (!instance || !instance._textOverlay) return;

    var to = instance._textOverlay;
    var text = to.textarea.value;

    if (text && text.trim()) {
        paintSaveUndoStateInstance(instanceId);

        var font = to.fontSel.value;
        var size = parseInt(to.sizeSel.value);
        var weight = to.boldBtn.classList.contains('active') ? 'bold' : 'normal';
        var style = to.italicBtn.classList.contains('active') ? 'italic' : 'normal';
        var zoom = instance.state.zoom || 1;

        // Calculate canvas position from overlay position
        var overlayLeft = parseFloat(to.overlay.style.left) || 0;
        var overlayTop = parseFloat(to.overlay.style.top) || 0;
        // Toolbar height offset
        var toolbarH = to.overlay.querySelector('.paint-text-toolbar').offsetHeight || 24;
        var drawX = overlayLeft / zoom;
        var drawY = (overlayTop + toolbarH) / zoom;

        var ctx = instance.ctx;
        ctx.font = style + ' ' + weight + ' ' + size + 'px ' + font;
        ctx.fillStyle = instance.state.fgColor;
        ctx.textBaseline = 'top';

        // Draw each line
        var lines = text.split('\n');
        var lineHeight = size * 1.2;
        for (var i = 0; i < lines.length; i++) {
            ctx.fillText(lines[i], drawX, drawY + i * lineHeight);
        }

        ctx.textBaseline = 'alphabetic';
        instance.modified = true;
        debouncedPaintSave();
    }

    to.overlay.remove();
    instance._textOverlay = null;
}

/**
 * Draw shape preview for instance
 */
function drawShapePreviewInstance(e, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const state = instance.state;
    const previewCtx = instance.previewCtx;
    if (!previewCtx) return;

    const pos = getPaintMousePosInstance(e, instanceId);

    // Polygon preview (works without isDrawing)
    if (state.tool === 'polygon' && state.isPolygonMode && state.polygonPoints.length > 0) {
        clearPreviewCanvasInstance(instanceId);
        var pts = state.polygonPoints;
        var last = pts[pts.length - 1];
        previewCtx.beginPath();
        previewCtx.moveTo(last.x, last.y);
        previewCtx.lineTo(pos.x, pos.y);
        previewCtx.strokeStyle = state.fgColor;
        previewCtx.lineWidth = state.brushSize;
        previewCtx.lineCap = 'round';
        previewCtx.stroke();
        return;
    }

    // Curve preview — step 1: show live bezier as mouse moves
    if (state.tool === 'curve' && state.curveStep === 1) {
        clearPreviewCanvasInstance(instanceId);
        var cs = state.curveStart, ce = state.curveEnd;
        previewCtx.beginPath();
        previewCtx.moveTo(cs.x, cs.y);
        previewCtx.quadraticCurveTo(pos.x, pos.y, ce.x, ce.y);
        previewCtx.strokeStyle = state.fgColor;
        previewCtx.lineWidth = state.brushSize;
        previewCtx.lineCap = 'round';
        previewCtx.stroke();
        return;
    }

    // All remaining previews require isDrawing
    if (!state.isDrawing) return;

    // Rectselect preview (dashed rectangle during drag)
    if (state.tool === 'rectselect' && !state.isMovingSelection) {
        clearPreviewCanvasInstance(instanceId);
        previewCtx.setLineDash([4, 4]);
        previewCtx.strokeStyle = '#000000';
        previewCtx.lineWidth = 1;
        previewCtx.strokeRect(state.startX, state.startY, pos.x - state.startX, pos.y - state.startY);
        previewCtx.setLineDash([]);
        return;
    }

    if (!['line', 'rect', 'filledRect', 'ellipse', 'filledEllipse', 'roundrect', 'curve'].includes(state.tool)) return;

    clearPreviewCanvasInstance(instanceId);

    previewCtx.strokeStyle = state.fgColor;
    previewCtx.fillStyle = state.fgColor;
    previewCtx.lineWidth = state.brushSize;

    if (state.tool === 'line' || state.tool === 'curve') {
        previewCtx.beginPath();
        previewCtx.moveTo(state.startX, state.startY);
        previewCtx.lineTo(pos.x, pos.y);
        previewCtx.stroke();
    } else if (state.tool === 'rect') {
        previewCtx.strokeRect(state.startX, state.startY, pos.x - state.startX, pos.y - state.startY);
    } else if (state.tool === 'filledRect') {
        previewCtx.fillRect(state.startX, state.startY, pos.x - state.startX, pos.y - state.startY);
    } else if (state.tool === 'ellipse') {
        drawEllipseInstance(previewCtx, state.startX, state.startY, pos.x, pos.y, state.fgColor, state.brushSize, false);
    } else if (state.tool === 'filledEllipse') {
        drawEllipseInstance(previewCtx, state.startX, state.startY, pos.x, pos.y, state.fgColor, state.brushSize, true);
    } else if (state.tool === 'roundrect') {
        previewCtx.strokeStyle = state.fgColor;
        previewCtx.lineWidth = state.brushSize;
        drawRoundRectPath(previewCtx, state.startX, state.startY, pos.x - state.startX, pos.y - state.startY, 10);
        previewCtx.stroke();
    }
}

/**
 * Get pixel color from ImageData array
 */
function getPixelColor(data, x, y, width) {
    var idx = (y * width + x) * 4;
    return { r: data[idx], g: data[idx + 1], b: data[idx + 2], a: data[idx + 3] };
}

/**
 * Set pixel color in ImageData array
 */
function setPixelColor(data, x, y, width, color) {
    var idx = (y * width + x) * 4;
    data[idx] = color.r;
    data[idx + 1] = color.g;
    data[idx + 2] = color.b;
    data[idx + 3] = 255;
}

/**
 * Check if two colors match (exact RGBA comparison)
 */
function colorsMatch(c1, c2) {
    return c1.r === c2.r && c1.g === c2.g && c1.b === c2.b && c1.a === c2.a;
}

/**
 * Flood fill for instance
 */
function floodFillInstance(x, y, fillColor, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const canvas = instance.canvas;
    const ctx = instance.ctx;

    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;

    const targetColor = getPixelColor(data, x, y, canvas.width);
    const fillRgb = hexToRgb(fillColor);

    if (targetColor.r === fillRgb.r && targetColor.g === fillRgb.g && targetColor.b === fillRgb.b) return;

    const stack = [[x, y]];

    while (stack.length > 0) {
        const [cx, cy] = stack.pop();
        if (cx < 0 || cx >= canvas.width || cy < 0 || cy >= canvas.height) continue;

        const currentColor = getPixelColor(data, cx, cy, canvas.width);
        if (!colorsMatch(currentColor, targetColor)) continue;

        setPixelColor(data, cx, cy, canvas.width, fillRgb);

        stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
    }

    ctx.putImageData(imageData, 0, 0);
}

/**
 * Pick color for instance
 */
function pickColorInstance(x, y, instanceId) {
    const instance = getPaintInstance(instanceId);
    if (!instance) return;

    const pixel = instance.ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
    const color = `#${pixel[0].toString(16).padStart(2, '0')}${pixel[1].toString(16).padStart(2, '0')}${pixel[2].toString(16).padStart(2, '0')}`;
    instance.state.fgColor = color;

    // Find panel and update colors
    const panelId = instance.panelId;
    const panel = document.getElementById(panelId);
    if (panel) {
        updatePaintColorsInstance(panel, instanceId);
    }
}

/**
 * Save all paint instances to localStorage
 */
function saveAllPaintInstances() {
    const instancesData = [];

    paintInstances.forEach((instance, instanceId) => {
        const panelId = instance.panelId;
        const panel = document.getElementById(panelId);

        if (panel && instance.canvas) {
            const isMinimized = panel.classList.contains('minimized');
            const minimizeState = panel._minimizeState || {};

            // Store canvas blob in its own key — keeps the instances JSON slim.
            setPaintCanvasData(instanceId, instance.canvas.toDataURL('image/webp', 0.92));

            instancesData.push({
                instanceId: instanceId,
                currentFile: instance.currentFile,
                modified: instance.modified,
                canvasWidth: instance.canvas.width,
                canvasHeight: instance.canvas.height,
                isMinimized: isMinimized,
                savedLeft: minimizeState.savedLeft || null,
                savedTop: minimizeState.savedTop || null,
                savedWidth: minimizeState.savedWidth || null,
                savedHeight: minimizeState.savedHeight || null,
                position: {
                    left: panel.style.left,
                    top: panel.style.top,
                    width: panel.style.width,
                    height: panel.style.height
                }
            });
        }
    });

    appStorage.setItem(PAINT_INSTANCES_KEY, JSON.stringify({
        instances: instancesData,
        counter: paintInstanceCounter,
        timestamp: Date.now()
    }));
}

/**
 * Restore paint instances from localStorage
 */
function restorePaintInstances() {
    const saved = appStorage.getItem(PAINT_INSTANCES_KEY);
    if (!saved) return;

    try {
        const data = JSON.parse(saved);
        if (!data.instances || data.instances.length === 0) return;

        // Restore counter
        paintInstanceCounter = data.counter || 0;

        // Recreate each instance
        data.instances.forEach(instanceData => {
            const match = instanceData.instanceId.match(/paint_(\d+)/);
            if (!match) return;

            const instanceNum = parseInt(match[1]);
            const instanceId = `paint_${instanceNum}`;
            const panelId = `paintPanel_${instanceNum}`;

            // Get the template paint panel
            const template = document.getElementById('paintPanel');
            if (!template) return;

            // Clone the template
            const panel = template.cloneNode(true);
            panel.id = panelId;
            panel.setAttribute('data-instance-id', instanceId);
            panel.style.display = 'flex';
            panel.classList.add('open');

            // Restore minimized state if it was minimized before reload
            if (instanceData.isMinimized) {
                // Store pre-minimize dimensions so restore works properly
                panel._minimizeState = {
                    isMinimized: false, // Must be false so click handler minimizes instead of restores
                    savedTop: instanceData.savedTop || '',
                    savedLeft: instanceData.savedLeft || '',
                    savedWidth: instanceData.savedWidth || '',
                    savedHeight: instanceData.savedHeight || ''
                };
            } else {
                panel.classList.remove('minimized');
            }

            // Restore position
            if (instanceData.position && instanceData.position.left) {
                panel.style.left = instanceData.position.left;
            } else {
                panel.style.left = (120 + ((instanceNum - 1) % 10) * 30) + 'px';
            }
            if (instanceData.position && instanceData.position.top) {
                panel.style.top = instanceData.position.top;
            } else {
                panel.style.top = (80 + ((instanceNum - 1) % 10) * 30) + 'px';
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

            // Update header title
            const headerTitle = panel.querySelector('.paint-header h3');
            if (headerTitle) {
                const fileName = instanceData.currentFile || 'Untitled';
                const modifiedMark = instanceData.modified ? '*' : '';
                headerTitle.innerHTML = `${renderIcon('paint', 'app-icon panel-title-icon')} ${modifiedMark}${fileName} - Paint`;
            }

            // Add to DOM
            document.body.appendChild(panel);

            // Initialize canvas and state
            const canvas = panel.querySelector('[data-original-id="paintCanvas"]');
            const previewCanvas = panel.querySelector('[data-original-id="paintPreviewCanvas"]');

            if (!canvas) {
                panel.remove();
                return;
            }

            const ctx = canvas.getContext('2d');
            let previewCtx = null;
            if (previewCanvas) {
                previewCtx = previewCanvas.getContext('2d');
                previewCanvas.width = canvas.width;
                previewCanvas.height = canvas.height;
            }

            // Create instance state
            const state = createDefaultPaintState();

            // Store instance data
            paintInstances.set(instanceId, {
                panelId: panelId,
                canvas: canvas,
                ctx: ctx,
                previewCanvas: previewCanvas,
                previewCtx: previewCtx,
                state: state,
                currentFile: instanceData.currentFile || null,
                modified: instanceData.modified || false
            });

            // Restore canvas content — read from per-instance key (new format)
            // with fallback to inline canvasData (legacy / migration not yet run).
            const canvasData = getPaintCanvasData(instanceId) || instanceData.canvasData || '';
            if (canvasData) {
                const img = new Image();
                img.onload = () => {
                    ctx.drawImage(img, 0, 0);
                    // Save initial undo state after loading
                    paintSaveUndoStateInstance(instanceId);
                };
                img.src = canvasData;
            } else {
                // White background if no data
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                paintSaveUndoStateInstance(instanceId);
            }

            // Setup event listeners
            setupPaintInstanceEvents(panel, instanceId);

            // Make panel draggable and resizable
            if (typeof makePanelDraggable === 'function') {
                makePanelDraggable(panelId, '.paint-header');
            }
            if (typeof makeResizable === 'function') {
                makeResizable(panelId);
            }
            if (typeof setupPanelControls === 'function') {
                setupPanelControls(panelId, '.paint-canvas-container');
            }

            // Setup maximize button for this instance
            const maximizeBtn = panel.querySelector('.btn-maximize');
            if (maximizeBtn && typeof togglePanelMaximize === 'function') {
                maximizeBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    togglePanelMaximize(panel, maximizeBtn);
                });
            }

            // Create taskbar entry
            createPaintTaskbarEntry(panelId, instanceId, instanceData.currentFile);

            // Update UI
            updatePaintColorsInstance(panel, instanceId);
            updatePaintToolSelectionInstance(panel, instanceId);
            updateCanvasSizeDisplayInstance(panel, instanceId);

            // Restore minimized state (deferred to let DOM settle)
            if (instanceData.isMinimized) {
                setTimeout(() => {
                    const minimizeButton = panel.querySelector('.btn-minimize');
                    if (minimizeButton) {
                        minimizeButton.click();
                    }
                }, 200);
            }
        });

    } catch (e) {
        // Error restoring paint instances - silently fail
    }
}

// ── One-time startup migration ─────────────────────────────────────────────
// Move canvasData blobs out of the coc_paint_instances JSON into per-instance
// keys, keeping the master record slim.
// Deferred via setTimeout so appStorage is guaranteed initialised.
(function _migratePaintCanvasData() {
    setTimeout(function() {
        if (typeof appStorage === 'undefined') return;
        if (appStorage.getItem(PAINT_CANVAS_MIGRATION_FLAG)) return;
        try {
            var raw = appStorage.getItem(PAINT_INSTANCES_KEY);
            if (!raw) { appStorage.setItem(PAINT_CANVAS_MIGRATION_FLAG, '1'); return; }
            var data;
            try { data = JSON.parse(raw); } catch (e) { return; }
            if (!data || !Array.isArray(data.instances)) {
                appStorage.setItem(PAINT_CANVAS_MIGRATION_FLAG, '1'); return;
            }
            var changed = false;
            data.instances = data.instances.map(function(inst) {
                var id = inst && inst.instanceId;
                if (!id) return inst;
                var copy = Object.assign({}, inst);
                var cd = (copy.canvasData || '').toString();
                if (cd && cd.startsWith('data:')) {
                    if (!appStorage.getItem(PAINT_CANVAS_PREFIX + id)) {
                        appStorage.setItem(PAINT_CANVAS_PREFIX + id, cd);
                    }
                    delete copy.canvasData;
                    changed = true;
                }
                return copy;
            });
            if (changed) {
                appStorage.setItem(PAINT_INSTANCES_KEY, JSON.stringify(data));
            }
            appStorage.setItem(PAINT_CANVAS_MIGRATION_FLAG, '1');
        } catch (e) { }
    }, 0);
}());

/**
 * Initialize Paint (for template - keep hidden)
 */
function initPaint() {
    const panel = document.getElementById('paintPanel');
    if (!panel) return;

    // IMPORTANT: Keep the template paint hidden - it's only used as a template for cloning
    panel.style.display = 'none';
    panel.classList.remove('open');

    // Remove any taskbar entry for the template (it shouldn't have one)
    const taskbar = document.getElementById('taskbar');
    if (taskbar) {
        const templateEntry = taskbar.querySelector('[data-panel-id="paintPanel"]');
        if (templateEntry) {
            templateEntry.remove();
        }
    }

    // Restore any saved paint instances
    restorePaintInstances();
}

/**
 * Update canvas size display in status bar
 */
function updateCanvasSizeDisplay() {
    const sizeEl = document.getElementById('paintCanvasSize');
    if (sizeEl && paintCanvas) {
        sizeEl.innerHTML = `${paintCanvas.width} x ${paintCanvas.height}`;
    }
}

/**
 * Clear preview canvas
 */
function clearPreviewCanvas() {
    if (paintPreviewCtx && paintPreviewCanvas) {
        paintPreviewCtx.clearRect(0, 0, paintPreviewCanvas.width, paintPreviewCanvas.height);
    }
}

/**
 * Save undo state for Paint
 */
function paintSaveUndoState() {
    if (!paintCanvas || !paintCtx) return;
    const imageData = paintCanvas.toDataURL();
    paintState.undoStack.push(imageData);
    if (paintState.undoStack.length > 50) {
        paintState.undoStack.shift();
    }
    paintState.redoStack = [];
}

/**
 * Undo last action
 */
function paintUndo() {
    if (!paintState || !paintState.undoStack || paintState.undoStack.length === 0) return;
    // Save current canvas state to redo stack
    paintState.redoStack.push(paintCanvas.toDataURL());
    // Pop and load previous state
    const previous = paintState.undoStack.pop();
    loadImageToCanvas(previous);
}

/**
 * Redo last undone action
 */
function paintRedo() {
    if (!paintState || paintState.redoStack.length === 0) return;
    // Save current canvas state to undo stack
    paintState.undoStack.push(paintCanvas.toDataURL());
    // Pop and load from redo stack
    const next = paintState.redoStack.pop();
    loadImageToCanvas(next);
}

/**
 * Load image data to canvas
 */
function loadImageToCanvas(dataUrl) {
    const img = new Image();
    img.onload = () => {
        paintCtx.fillStyle = '#ffffff';
        paintCtx.fillRect(0, 0, paintCanvas.width, paintCanvas.height);
        paintCtx.drawImage(img, 0, 0);
    };
    img.src = dataUrl;
}

/**
 * Clear canvas
 */
function paintClear() {
    if (!paintCtx) return;
    paintSaveUndoState();
    paintCtx.fillStyle = paintState.bgColor;
    paintCtx.fillRect(0, 0, paintCanvas.width, paintCanvas.height);
    savePaintContent();
}

/**
 * Spray paint (airbrush) for template panel
 */
function sprayPaint(x, y) {
    if (!paintCtx) return;
    const radius = paintState.brushSize * 3;
    const density = Math.floor(radius * 2);
    paintCtx.fillStyle = paintState.fgColor;
    for (let i = 0; i < density; i++) {
        const angle = Math.random() * Math.PI * 2;
        const r = Math.random() * radius;
        const dx = x + r * Math.cos(angle);
        const dy = y + r * Math.sin(angle);
        paintCtx.fillRect(dx, dy, 1, 1);
    }
}

/**
 * Flip/Rotate (template panel)
 */
function paintFlipRotate() {
    if (!paintCtx || !paintCanvas) return;
    paintSaveUndoState();
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = paintCanvas.width;
    tempCanvas.height = paintCanvas.height;
    const tempCtx = tempCanvas.getContext('2d');
    tempCtx.translate(tempCanvas.width, 0);
    tempCtx.scale(-1, 1);
    tempCtx.drawImage(paintCanvas, 0, 0);
    paintCtx.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
    paintCtx.drawImage(tempCanvas, 0, 0);
    savePaintContent();
}

/**
 * Invert Colors (template panel)
 */
function paintInvertColors() {
    if (!paintCtx || !paintCanvas) return;
    paintSaveUndoState();
    const imageData = paintCtx.getImageData(0, 0, paintCanvas.width, paintCanvas.height);
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
        data[i] = 255 - data[i];
        data[i + 1] = 255 - data[i + 1];
        data[i + 2] = 255 - data[i + 2];
    }
    paintCtx.putImageData(imageData, 0, 0);
    savePaintContent();
}

/**
 * Attributes/Resize (template panel)
 */
function paintAttributes() {
    if (!paintCtx || !paintCanvas) return;
    const newWidth = prompt('Width:', paintCanvas.width);
    if (!newWidth) return;
    const newHeight = prompt('Height:', paintCanvas.height);
    if (!newHeight) return;
    const w = parseInt(newWidth);
    const h = parseInt(newHeight);
    if (isNaN(w) || isNaN(h) || w < 1 || h < 1) return;
    paintSaveUndoState();
    const imageData = paintCtx.getImageData(0, 0, paintCanvas.width, paintCanvas.height);
    paintCanvas.width = w;
    paintCanvas.height = h;
    const previewCanvas = document.getElementById('paintPreviewCanvas');
    if (previewCanvas) {
        previewCanvas.width = w;
        previewCanvas.height = h;
    }
    paintCtx.fillStyle = paintState.bgColor;
    paintCtx.fillRect(0, 0, w, h);
    paintCtx.putImageData(imageData, 0, 0);
    savePaintContent();
}

/**
 * Edit Colors - opens the custom color picker (template panel)
 */
function paintEditColors() {
    const customColorInput = document.getElementById('paintCustomColor');
    if (customColorInput) customColorInput.click();
}

/**
 * Update color displays
 */
function updatePaintColors() {
    const fgEl = document.getElementById('paintFgColor');
    const bgEl = document.getElementById('paintBgColor');
    if (fgEl) fgEl.style.background = paintState.fgColor;
    if (bgEl) bgEl.style.background = paintState.bgColor;
}

/**
 * Update tool selection UI
 */
function updatePaintToolSelection() {
    document.querySelectorAll('.paint-tool').forEach(btn => {
        btn.classList.remove('active');
    });
    const toolBtn = document.getElementById('paintTool' + paintState.tool.charAt(0).toUpperCase() + paintState.tool.slice(1));
    if (toolBtn) toolBtn.classList.add('active');
}

/**
 * Get mouse position on canvas
 */
function getPaintMousePos(e) {
    const rect = paintCanvas.getBoundingClientRect();
    return {
        x: (e.clientX - rect.left) / paintState.zoom,
        y: (e.clientY - rect.top) / paintState.zoom
    };
}

/**
 * Start drawing
 */
function paintStartDraw(e) {
    if (!paintCanvas) return;

    const pos = getPaintMousePos(e);
    paintState.lastX = pos.x;
    paintState.lastY = pos.y;
    paintState.startX = pos.x;
    paintState.startY = pos.y;

    if (paintState.tool === 'fill') {
        // Save state BEFORE fill operation
        paintSaveUndoState();
        floodFill(Math.floor(pos.x), Math.floor(pos.y), paintState.fgColor);
        savePaintContent();
    } else if (paintState.tool === 'picker') {
        pickColor(pos.x, pos.y);
    } else {
        // For all drawing tools, save state BEFORE starting to draw
        paintSaveUndoState();
        paintState.isDrawing = true;

        if (paintState.tool === 'pencil' || paintState.tool === 'brush' || paintState.tool === 'eraser') {
            // Draw a dot for single click
            paintCtx.beginPath();
            paintCtx.arc(pos.x, pos.y, paintState.brushSize / 2, 0, Math.PI * 2);
            paintCtx.fillStyle = paintState.tool === 'eraser' ? paintState.bgColor : paintState.fgColor;
            paintCtx.fill();
        } else if (paintState.tool === 'airbrush') {
            sprayPaint(pos.x, pos.y);
        }
    }

    // Clear preview canvas when starting
    clearPreviewCanvas();
}

/**
 * Continue drawing
 */
function paintDraw(e) {
    const pos = getPaintMousePos(e);

    // Update coordinates display
    const coordsEl = document.getElementById('paintCoords');
    if (coordsEl) {
        coordsEl.textContent = `${Math.floor(pos.x)}, ${Math.floor(pos.y)}`;
    }

    if (!paintState.isDrawing) return;

    if (paintState.tool === 'pencil' || paintState.tool === 'brush' || paintState.tool === 'eraser') {
        paintCtx.beginPath();
        paintCtx.moveTo(paintState.lastX, paintState.lastY);
        paintCtx.lineTo(pos.x, pos.y);
        paintCtx.strokeStyle = paintState.tool === 'eraser' ? paintState.bgColor : paintState.fgColor;
        paintCtx.lineWidth = paintState.tool === 'brush' ? paintState.brushSize * 2 : paintState.brushSize;
        paintCtx.lineCap = 'round';
        paintCtx.lineJoin = 'round';
        paintCtx.stroke();
        paintState.lastX = pos.x;
        paintState.lastY = pos.y;
    } else if (paintState.tool === 'airbrush') {
        sprayPaint(pos.x, pos.y);
        paintState.lastX = pos.x;
        paintState.lastY = pos.y;
    } else if (paintState.tool === 'line' || paintState.tool === 'rect' || paintState.tool === 'ellipse' || paintState.tool === 'roundrect') {
        // Draw preview on the preview canvas
        drawShapePreview(pos.x, pos.y);
    }
}

/**
 * Draw shape preview on preview canvas
 */
function drawShapePreview(currentX, currentY) {
    if (!paintPreviewCtx || !paintPreviewCanvas) return;

    // Clear previous preview
    paintPreviewCtx.clearRect(0, 0, paintPreviewCanvas.width, paintPreviewCanvas.height);

    paintPreviewCtx.strokeStyle = paintState.fgColor;
    paintPreviewCtx.lineWidth = paintState.brushSize;
    paintPreviewCtx.lineCap = 'round';
    paintPreviewCtx.lineJoin = 'round';

    if (paintState.tool === 'line') {
        paintPreviewCtx.beginPath();
        paintPreviewCtx.moveTo(paintState.startX, paintState.startY);
        paintPreviewCtx.lineTo(currentX, currentY);
        paintPreviewCtx.stroke();
    } else if (paintState.tool === 'rect') {
        paintPreviewCtx.strokeRect(
            paintState.startX,
            paintState.startY,
            currentX - paintState.startX,
            currentY - paintState.startY
        );
    } else if (paintState.tool === 'ellipse') {
        const cx = (paintState.startX + currentX) / 2;
        const cy = (paintState.startY + currentY) / 2;
        const rx = Math.abs(currentX - paintState.startX) / 2;
        const ry = Math.abs(currentY - paintState.startY) / 2;
        if (rx > 0 && ry > 0) {
            paintPreviewCtx.beginPath();
            paintPreviewCtx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
            paintPreviewCtx.stroke();
        }
    } else if (paintState.tool === 'roundrect') {
        drawRoundRectPath(paintPreviewCtx, paintState.startX, paintState.startY, currentX - paintState.startX, currentY - paintState.startY, 10);
        paintPreviewCtx.stroke();
    }
}

/**
 * End drawing
 */
function paintEndDraw(e) {
    if (!paintState.isDrawing) return;
    paintState.isDrawing = false;

    // Clear preview canvas
    clearPreviewCanvas();

    const pos = getPaintMousePos(e);

    if (paintState.tool === 'line') {
        paintCtx.beginPath();
        paintCtx.moveTo(paintState.startX, paintState.startY);
        paintCtx.lineTo(pos.x, pos.y);
        paintCtx.strokeStyle = paintState.fgColor;
        paintCtx.lineWidth = paintState.brushSize;
        paintCtx.lineCap = 'round';
        paintCtx.stroke();
    } else if (paintState.tool === 'rect') {
        paintCtx.strokeStyle = paintState.fgColor;
        paintCtx.lineWidth = paintState.brushSize;
        paintCtx.strokeRect(
            paintState.startX,
            paintState.startY,
            pos.x - paintState.startX,
            pos.y - paintState.startY
        );
    } else if (paintState.tool === 'ellipse') {
        const cx = (paintState.startX + pos.x) / 2;
        const cy = (paintState.startY + pos.y) / 2;
        const rx = Math.abs(pos.x - paintState.startX) / 2;
        const ry = Math.abs(pos.y - paintState.startY) / 2;
        if (rx > 0 && ry > 0) {
            paintCtx.beginPath();
            paintCtx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
            paintCtx.strokeStyle = paintState.fgColor;
            paintCtx.lineWidth = paintState.brushSize;
            paintCtx.stroke();
        }
    } else if (paintState.tool === 'roundrect') {
        paintCtx.strokeStyle = paintState.fgColor;
        paintCtx.lineWidth = paintState.brushSize;
        drawRoundRectPath(paintCtx, paintState.startX, paintState.startY, pos.x - paintState.startX, pos.y - paintState.startY, 10);
        paintCtx.stroke();
    }

    savePaintContent();
}

/**
 * Flood fill (bucket tool)
 */
function floodFill(startX, startY, fillColor) {
    const imageData = paintCtx.getImageData(0, 0, paintCanvas.width, paintCanvas.height);
    const data = imageData.data;
    const width = paintCanvas.width;
    const height = paintCanvas.height;

    const startIdx = (startY * width + startX) * 4;
    const startR = data[startIdx];
    const startG = data[startIdx + 1];
    const startB = data[startIdx + 2];

    // Parse fill color
    const fill = hexToRgb(fillColor);
    if (!fill) return;

    // Don't fill if same color
    if (startR === fill.r && startG === fill.g && startB === fill.b) return;

    const stack = [[startX, startY]];
    const visited = new Set();

    while (stack.length > 0) {
        const [x, y] = stack.pop();
        const key = `${x},${y}`;
        if (visited.has(key)) continue;
        if (x < 0 || x >= width || y < 0 || y >= height) continue;

        const idx = (y * width + x) * 4;
        if (data[idx] !== startR || data[idx + 1] !== startG || data[idx + 2] !== startB) continue;

        visited.add(key);
        data[idx] = fill.r;
        data[idx + 1] = fill.g;
        data[idx + 2] = fill.b;
        data[idx + 3] = 255;

        stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }

    paintCtx.putImageData(imageData, 0, 0);
}

/**
 * Pick color from canvas
 */
function pickColor(x, y) {
    const pixel = paintCtx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
    paintState.fgColor = rgbToHex(pixel[0], pixel[1], pixel[2]);
    updatePaintColors();
}

/**
 * Convert hex to RGB
 */
function hexToRgb(hex) {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? {
        r: parseInt(result[1], 16),
        g: parseInt(result[2], 16),
        b: parseInt(result[3], 16)
    } : null;
}

/**
 * Convert RGB to hex
 */
function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map(x => x.toString(16).padStart(2, '0')).join('');
}

/**
 * Save paint content to localStorage
 */
function savePaintContent() {
    if (!paintCanvas) return;
    const data = {
        image: paintCanvas.toDataURL(),
        timestamp: Date.now()
    };
    appStorage.setItem(PAINT_STORAGE_KEY, JSON.stringify(data));
}

/**
 * Load paint content from localStorage
 */
function loadPaintContent() {
    const saved = appStorage.getItem(PAINT_STORAGE_KEY);
    if (!saved) return;

    try {
        const data = JSON.parse(saved);
        if (data.image) {
            const img = new Image();
            img.onload = () => {
                // Only reset undo if user hasn't started drawing yet
                // (stack would have more than 1 item if user drew something)
                if (paintState.undoStack.length <= 1) {
                    paintCtx.fillStyle = '#ffffff';
                    paintCtx.fillRect(0, 0, paintCanvas.width, paintCanvas.height);
                    paintCtx.drawImage(img, 0, 0);
                    // Reset undo stack with loaded image as initial state
                    paintState.undoStack = [];
                    paintState.redoStack = [];
                    paintSaveUndoState();
                }
            };
            img.src = data.image;
        }
    } catch (e) { }
}

var _paintTemplateLastSave = null;

async function paintSaveFile() {
    if (!paintCanvas) return;
    if (_paintTemplateLastSave) {
        await paintTemplateQuickSave();
        return;
    }
    paintSaveFileAs();
}

async function paintSaveFileAs() {
    if (!paintCanvas) return;
    if (typeof window.showStorageDialog === 'function') {
        var blobStorage = await new Promise(function(resolve, reject) {
            try {
                paintCanvas.toBlob(function(b) {
                    if (b) resolve(b);
                    else reject(new Error('Failed to encode image.'));
                }, 'image/png');
            } catch (e) {
                reject(e);
            }
        });
        var storageResult = await window.showStorageDialog({
            mode: 'save',
            title: 'Save Image',
            message: 'Choose where to save the image.',
            defaultFilename: 'untitled.png',
            content: blobStorage,
            rawBinary: true,
            noCompress: true,
            mimeType: 'image/png',
            recentApp: 'paint',
            allowDownload: true,
            allowHome: true,
            allowServer: true
        });
        if (storageResult && storageResult.saved) {
            var savedName = String(storageResult.filename || storageResult.displayPath || 'untitled.png').trim() || 'untitled.png';
            _paintTemplateLastSave = normalizeStorageSaveTarget(
                storageResult.destination === 'server'
                    ? { destination: 'server', serverPath: getStorageDialogBackendPath(storageResult), canonicalPath: storageResult.canonicalPath || '' }
                    : (storageResult.destination === 'home'
                        ? { destination: 'home', vfsPath: getStorageDialogBackendPath(storageResult), canonicalPath: storageResult.canonicalPath || '' }
                        : { destination: 'file', downloadFilename: savedName })
            );
        }
        return;
    }
    var dest = await notepadAskDestination();
    if (!dest) return;
    if (dest === 'server' && typeof window.showServerSaveDialog === 'function') {
        var blob = await new Promise(function(resolve, reject) {
            try {
                paintCanvas.toBlob(function(b) {
                    if (b) resolve(b);
                    else reject(new Error('Failed to encode image for upload.'));
                }, 'image/png');
            } catch (e) {
                reject(e);
            }
        });
        var result = await window.showServerSaveDialog('untitled.png', blob, { rawBinary: true, noCompress: true, recentApp: 'paint' });
        if (result.saved) {
            _paintTemplateLastSave = normalizeStorageSaveTarget({ destination: 'server', serverPath: result.path, canonicalPath: result.canonicalPath || '' });
        }
    } else if ((dest === 'vfs' || dest === 'home') && typeof window.showVfsSaveDialog === 'function') {
        var blobVfs = await new Promise(function(resolve, reject) {
            try {
                paintCanvas.toBlob(function(b) {
                    if (b) resolve(b);
                    else reject(new Error('Failed to encode image.'));
                }, 'image/png');
            } catch (e) {
                reject(e);
            }
        });
        var arrayBuf = await blobVfs.arrayBuffer();
        var vfsResult = await window.showVfsSaveDialog('untitled.png', arrayBuf, { recentApp: 'paint', mimeType: 'image/png' });
        if (vfsResult.saved) {
            _paintTemplateLastSave = normalizeStorageSaveTarget({ destination: 'home', vfsPath: vfsResult.path, canonicalPath: vfsResult.canonicalPath || '' });
        }
    } else {
        var link = document.createElement('a');
        var filename = 'paint-' + Date.now() + '.png';
        link.download = filename;
        link.href = paintCanvas.toDataURL('image/png');
        link.click();
        _paintTemplateLastSave = { destination: 'file', downloadFilename: filename };
    }
}

async function paintTemplateQuickSave() {
    var s = normalizeStorageSaveTarget(_paintTemplateLastSave) || _paintTemplateLastSave;
    _paintTemplateLastSave = s;
    try {
        if (s.destination === 'server') {
            var fmt = paintGetMimeAndQuality(s.serverPath);
            var blob = await new Promise(function(resolve, reject) {
                try {
                    paintCanvas.toBlob(function(b) {
                        if (b) resolve(b);
                        else reject(new Error('Failed to encode image for upload.'));
                    }, fmt.mime, fmt.quality);
                } catch (e) {
                    reject(e);
                }
            });
            await window.silentServerSave(s.serverPath, blob, false, { rawBinary: true, recentApp: 'paint' });
        } else if (s.destination === 'vfs' || s.destination === 'home') {
            var fmtVfs = paintGetMimeAndQuality(s.vfsPath);
            var blobVfs = await new Promise(function(resolve, reject) {
                try {
                    paintCanvas.toBlob(function(b) {
                        if (b) resolve(b);
                        else reject(new Error('Failed to encode image.'));
                    }, fmtVfs.mime, fmtVfs.quality);
                } catch (e) {
                    reject(e);
                }
            });
            var arrayBuf = await blobVfs.arrayBuffer();
            await window.silentVfsSave(s.vfsPath, arrayBuf, { appId: 'paint', mimeType: fmtVfs.mime });
        } else {
            var link = document.createElement('a');
            link.download = s.downloadFilename;
            link.href = paintCanvas.toDataURL('image/png');
            link.click();
        }
    } catch (err) {
        alert('Save failed: ' + err.message);
        _paintTemplateLastSave = null;
    }
}

async function paintOpenFile() {
    if (typeof window.showStorageDialog === 'function') {
        var storageResult = await window.showStorageDialog({
            mode: 'open',
            title: 'Open Image',
            message: 'Choose where to open the image from.',
            binary: true,
            recentApp: 'paint',
            allowFile: true,
            allowHome: true,
            allowServer: true
        });
        if (!storageResult || !storageResult.loaded) return;
        var fileName = String(storageResult.filename || storageResult.displayPath || 'image').trim() || 'image';
        var extStorage = fileName.toLowerCase().split('.').pop();
        var mimeStorage = storageResult.mimeType || (extStorage === 'png' ? 'image/png' : extStorage === 'jpg' || extStorage === 'jpeg' ? 'image/jpeg' : 'image/webp');
        var imageBlob = storageResult.blob || await convertBinaryContentToBlob(storageResult.content, mimeStorage);
        if (!imageBlob) {
            alert('Open failed: Invalid image data.');
            return;
        }
        var objectUrl = URL.createObjectURL(imageBlob);
        var imgStorage = new Image();
        imgStorage.onload = function() {
            try {
                paintSaveUndoState();
                paintCtx.fillStyle = '#ffffff';
                paintCtx.fillRect(0, 0, paintCanvas.width, paintCanvas.height);
                paintCtx.drawImage(imgStorage, 0, 0);
                paintSaveUndoState();
                _paintTemplateLastSave = normalizeStorageSaveTarget(
                    storageResult.source === 'server'
                        ? { destination: 'server', serverPath: getStorageDialogBackendPath(storageResult), canonicalPath: storageResult.canonicalPath || '' }
                        : (storageResult.source === 'home'
                            ? { destination: 'home', vfsPath: getStorageDialogBackendPath(storageResult), canonicalPath: storageResult.canonicalPath || '' }
                            : null)
                );
            } finally {
                URL.revokeObjectURL(objectUrl);
            }
        };
        imgStorage.onerror = function() {
            URL.revokeObjectURL(objectUrl);
            alert('Open failed: Failed to decode image.');
        };
        imgStorage.src = objectUrl;
        return;
    }
    var source = await notepadAskSource();
    if (!source) return;
    if (source === 'server' && typeof window.showServerOpenDialog === 'function') {
        var result = await window.showServerOpenDialog({ binary: true, recentApp: 'paint' });
        if (result.loaded && result.content) {
            var img = new Image();
            img.onload = function() {
                paintSaveUndoState();
                paintCtx.fillStyle = '#ffffff';
                paintCtx.fillRect(0, 0, paintCanvas.width, paintCanvas.height);
                paintCtx.drawImage(img, 0, 0);
                paintSaveUndoState();
                _paintTemplateLastSave = normalizeStorageSaveTarget({ destination: 'server', serverPath: result.path, canonicalPath: result.canonicalPath || '' });
            };
            var ext = (result.filename || '').toLowerCase().split('.').pop();
            var mime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/webp';
            img.src = 'data:' + mime + ';base64,' + result.content;
        }
    } else if ((source === 'vfs' || source === 'home') && typeof window.showVfsOpenDialog === 'function') {
        var vfsResult = await window.showVfsOpenDialog({ recentApp: 'paint' });
        if (vfsResult.loaded && vfsResult.content) {
            var imgVfs = new Image();
            imgVfs.onload = function() {
                paintSaveUndoState();
                paintCtx.fillStyle = '#ffffff';
                paintCtx.fillRect(0, 0, paintCanvas.width, paintCanvas.height);
                paintCtx.drawImage(imgVfs, 0, 0);
                paintSaveUndoState();
                _paintTemplateLastSave = normalizeStorageSaveTarget({ destination: 'home', vfsPath: vfsResult.path, canonicalPath: vfsResult.canonicalPath || '' });
            };
            if (vfsResult.content instanceof ArrayBuffer) {
                var blobVfs = new Blob([vfsResult.content]);
                imgVfs.src = URL.createObjectURL(blobVfs);
            } else {
                var extVfs = (vfsResult.filename || '').toLowerCase().split('.').pop();
                var mimeVfs = extVfs === 'png' ? 'image/png' : extVfs === 'jpg' || extVfs === 'jpeg' ? 'image/jpeg' : 'image/webp';
                imgVfs.src = 'data:' + mimeVfs + ';base64,' + btoa(vfsResult.content);
            }
        }
    } else {
        var input = document.getElementById('paintFileInput');
        if (input) input.click();
    }
}

function handlePaintFileLoad(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
        const img = new Image();
        img.onload = () => {
            paintSaveUndoState();
            paintCtx.fillStyle = '#ffffff';
            paintCtx.fillRect(0, 0, paintCanvas.width, paintCanvas.height);
            paintCtx.drawImage(img, 0, 0);
            paintSaveUndoState();
            _paintTemplateLastSave = null;
        };
        img.src = evt.target.result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
}

/**
 * New canvas
 */
function paintNew() {
    paintState.undoStack = [];
    paintState.redoStack = [];
    paintCtx.fillStyle = '#ffffff';
    paintCtx.fillRect(0, 0, paintCanvas.width, paintCanvas.height);
    paintSaveUndoState();
    appStorage.removeItem(PAINT_STORAGE_KEY);
}

// Initialize Paint event listeners
function initPaintEventListeners() {
    const panel = document.getElementById('paintPanel');
    if (!panel) return;

    // Canvas events
    const canvas = document.getElementById('paintCanvas');
    if (canvas) {
        canvas.addEventListener('mousedown', paintStartDraw);
        canvas.addEventListener('mousemove', paintDraw);
        canvas.addEventListener('mouseup', paintEndDraw);
        canvas.addEventListener('mouseleave', paintEndDraw);
    }

    // Tool buttons
    const tools = ['FreeSelect', 'RectSelect', 'Eraser', 'Fill', 'Picker', 'Magnifier', 'Pencil', 'Brush', 'Airbrush', 'Text', 'Line', 'Curve', 'Rect', 'Polygon', 'Ellipse', 'RoundRect'];
    tools.forEach(tool => {
        const btn = document.getElementById('paintTool' + tool);
        if (btn) {
            btn.addEventListener('click', () => {
                paintState.tool = tool.toLowerCase();
                updatePaintToolSelection();
            });
        }
    });

    // Line width selector (classic MSPaint style - clickable boxes)
    const sizeGroup = document.getElementById('paintSizeGroup');
    if (sizeGroup) {
        sizeGroup.querySelectorAll('.paint-size-option').forEach(opt => {
            opt.addEventListener('click', () => {
                sizeGroup.querySelectorAll('.paint-size-option').forEach(o => o.classList.remove('active'));
                opt.classList.add('active');
                paintState.brushSize = parseInt(opt.getAttribute('data-size'));
            });
        });
    }

    // Color palette
    document.querySelectorAll('.paint-color').forEach(colorEl => {
        colorEl.addEventListener('click', (e) => {
            if (e.button === 2) {
                paintState.bgColor = e.target.dataset.color;
            } else {
                paintState.fgColor = e.target.dataset.color;
            }
            updatePaintColors();
        });
        colorEl.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            paintState.bgColor = e.target.dataset.color;
            updatePaintColors();
        });
    });

    // Custom color picker
    const customColor = document.getElementById('paintCustomColor');
    if (customColor) {
        customColor.addEventListener('change', (e) => {
            paintState.fgColor = e.target.value;
            updatePaintColors();
        });
    }

    // Paint menu click handling - toggle dropdown on click
    panel.querySelectorAll('.paint-menu-item').forEach(menuItem => {
        const menuBtn = menuItem.querySelector('.paint-menu-btn');
        if (menuBtn) {
            menuBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                // Close other menus
                panel.querySelectorAll('.paint-menu-item.active').forEach(item => {
                    if (item !== menuItem) item.classList.remove('active');
                });
                // Toggle this menu
                menuItem.classList.toggle('active');
            });
        }
    });

    // Close menus when clicking elsewhere
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.paint-menubar')) {
            panel.querySelectorAll('.paint-menu-item.active').forEach(item => {
                item.classList.remove('active');
            });
        }
    });

    // Menu action buttons - use mousedown to ensure action fires before focus changes
    const menuActions = {
        'paintNew': paintNew,
        'paintOpen': paintOpenFile,
        'paintSave': paintSaveFile,
        'paintSaveAs': paintSaveFileAs,
        'paintExit': togglePaintPanel,
        'paintUndo': paintUndo,
        'paintRedo': paintRedo,
        'paintClear': paintClear,
        'paintFlipHoriz': paintFlipRotate,
        'paintInvert': paintInvertColors,
        'paintResize': paintAttributes,
        'paintEditColors': paintEditColors,
        'paintAbout': () => {
            if (typeof window.showCustomAlert === 'function') {
                window.showCustomAlert(
                    '<b>Drawing Tools:</b> Pencil, Brush, Eraser, Airbrush, Fill, Color Picker, Magnifier<br>' +
                    '<b>Shape Tools:</b> Line, Rectangle, Ellipse, Rounded Rect, Polygon, Curve<br>' +
                    '<b>Other:</b> Text, Select<br>' +
                    '<b>Shortcuts:</b> Ctrl+Z Undo, Ctrl+Y Redo, Ctrl+N New, Ctrl+S Save',
                    { title: 'Paint Help', icon: '\uD83C\uDFA8' }
                );
            } else {
                alert('Paint - A simple drawing application\nPart of Vellum OS for PWA and Web');
            }
        }
    };

    Object.entries(menuActions).forEach(([id, action]) => {
        const el = document.getElementById(id);
        if (el && !el._paintActionAttached) {
            el._paintActionAttached = true;
            // Use mousedown instead of click - fires before focus changes
            el.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                // Execute the action immediately
                action();
                // Close the menu after a tiny delay
                setTimeout(() => {
                    panel.querySelectorAll('.paint-menu-item.active').forEach(item => {
                        item.classList.remove('active');
                    });
                }, 10);
            });
        }
    });

    // File input
    const fileInput = document.getElementById('paintFileInput');
    if (fileInput) {
        fileInput.addEventListener('change', handlePaintFileLoad);
    }

    // Close button
    const closeBtn = document.getElementById('closePaint');
    if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            togglePaintPanel();
        });
    }
}

// Initialize Paint on DOM ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        setTimeout(initPaint, 450);
    });
} else {
    setTimeout(initPaint, 450);
}

// Keyboard shortcuts for Paint
document.addEventListener('keydown', (e) => {
    // Ctrl+Shift+P to toggle Paint
    if (e.ctrlKey && e.shiftKey && e.key === 'P') {
        e.preventDefault();
        togglePaintPanel();
        return;
    }

    // Paint-specific shortcuts when panel is open and focused
    const panel = document.getElementById('paintPanel');
    if (panel && panel.classList.contains('open')) {
        // Only handle if not typing in another input
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

        // Ctrl+Z for Undo
        if (e.ctrlKey && !e.shiftKey && e.key === 'z') {
            e.preventDefault();
            paintUndo();
            return;
        }

        // Ctrl+Y for Redo
        if (e.ctrlKey && e.key === 'y') {
            e.preventDefault();
            paintRedo();
            return;
        }

        // Ctrl+N for New
        if (e.ctrlKey && e.key === 'n') {
            e.preventDefault();
            paintNew();
            return;
        }

        // Ctrl+S for Save
        if (e.ctrlKey && e.key === 's') {
            e.preventDefault();
            paintSaveFile();
            return;
        }

        // Ctrl+O for Open
        if (e.ctrlKey && e.key === 'o') {
            e.preventDefault();
            paintOpenFile();
            return;
        }
    }
});

// Internal test helpers — used by test-paint-storage.js only
window._paintStorage = {
    getCanvas: getPaintCanvasData,
    setCanvas: setPaintCanvasData,
    clearCanvas: clearPaintCanvasData,
    CANVAS_PREFIX: PAINT_CANVAS_PREFIX,
    INSTANCES_KEY: PAINT_INSTANCES_KEY,
    MIGRATION_FLAG: PAINT_CANVAS_MIGRATION_FLAG,
    getInstances: function() { return paintInstances; }
};

// Save paint instances before page unload
window.addEventListener('beforeunload', () => {
    if (window.__fastRoomReload) return;
    if (paintInstances.size > 0) {
        saveAllPaintInstances();
    }
});

// Also save periodically to be safe
setInterval(() => {
    if (paintInstances.size > 0) {
        saveAllPaintInstances();
    }
}, 30000); // Every 30 seconds

window.VellumLazyFeatures.register('paint', {
    togglePaintPanel: togglePaintPanel,
    createPaintInstance: createPaintInstance,
    saveAllPaintInstances: saveAllPaintInstances,
    paintLoadBase64Image: paintLoadBase64Image
});
