(function (global) {
    'use strict';

    const modules = global.VellumWindowModules = global.VellumWindowModules || {};
    let installedApi = null;

    modules.taskbarNavigation = Object.freeze({
        install: function () {
            if (installedApi) return installedApi;

            // === TASKBAR ROW NAVIGATION ===
            // Manages pagination of taskbar entries when they overflow

            let taskbarCurrentRow = 0;
            let taskbarEntriesPerRow = 0;
            let taskbarTotalRows = 1;
            let taskbarUpdateInProgress = false;

            function verticalBar() {
                return ['left', 'right'].includes(document.body.dataset.taskbarPosition);
            }

            function beforeMidpoint(event, entry) {
                const rect = entry.getBoundingClientRect();
                return verticalBar() ? event.clientY < rect.top + rect.height / 2
                    : event.clientX < rect.left + rect.width / 2;
            }

            function startBarMove(event) {
                if (!event.isPrimary || event.button !== 0 || document.body.classList.contains('vellum-mobile-mode')) return;
                if (!event.target.matches('#taskbarGrip, #taskbar, #taskbarWrapper, .menu-bar, .app-header')) return;
                const header = event.currentTarget;
                const preview = document.createElement('div');
                preview.id = 'taskbarDropPreview';
                const controller = new AbortController();
                const options = { signal: controller.signal };
                header.setPointerCapture(event.pointerId);
                event.preventDefault();

                function move(e) {
                    if (e.pointerId !== event.pointerId) return;
                    if (!preview.isConnected) {
                        if (Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 5) return;
                        header.classList.add('moving');
                        document.body.append(preview);
                    }
                    const root = document.documentElement;
                    const distances = { top: e.clientY, bottom: root.clientHeight - e.clientY,
                        left: e.clientX, right: root.clientWidth - e.clientX };
                    const edge = Object.keys(distances).sort((a, b) => distances[a] - distances[b])[0];
                    preview.hidden = distances[edge] < 0 || distances[edge] > 40;
                    preview.dataset.edge = edge;
                }
                function cancel() {
                    controller.abort();
                    preview.remove();
                    header.classList.remove('moving');
                    if (header.hasPointerCapture(event.pointerId)) header.releasePointerCapture(event.pointerId);
                }
                header.addEventListener('pointermove', move, options);
                header.addEventListener('pointerup', e => {
                    if (e.pointerId !== event.pointerId) return;
                    move(e);
                    const position = preview.hidden ? null : preview.dataset.edge;
                    cancel();
                    if (position && position !== document.body.dataset.taskbarPosition) {
                        moveTaskbarToEdge(position);
                    }
                }, options);
                header.addEventListener('lostpointercapture', cancel, options);
                header.addEventListener('pointercancel', cancel, options);
                window.addEventListener('blur', cancel, options);
                window.addEventListener('keydown', e => {
                    if (e.key === 'Escape') cancel();
                }, options);
            }

            /**
             * Calculate how many taskbar entries fit in one row
             */
            function calculateTaskbarCapacity() {
                const taskbar = document.getElementById('taskbar');
                if (!taskbar) return 0;

                const entries = taskbar.querySelectorAll('.taskbar-entry');
                if (entries.length === 0) return 10; // Default estimate
                if (verticalBar()) {
                    const button = parseFloat(getComputedStyle(taskbar).getPropertyValue('--start-button-icon-only-size'));
                    return Math.max(1, Math.floor((taskbar.clientHeight + 4) / (button + 4)));
                }

                // Get taskbar width
                const taskbarRect = taskbar.getBoundingClientRect();
                const availableWidth = taskbarRect.width - 16; // Subtract padding

                // Temporarily show all entries to measure properly
                const hiddenEntries = [];
                entries.forEach(entry => {
                    if (entry.style.display === 'none') {
                        hiddenEntries.push(entry);
                        entry.style.display = '';
                    }
                });

                // Get average entry width (sample first few entries)
                let totalWidth = 0;
                const sampleCount = Math.min(entries.length, 5);
                for (let i = 0; i < sampleCount; i++) {
                    totalWidth += entries[i].getBoundingClientRect().width;
                }
                const avgEntryWidth = totalWidth / sampleCount + 4; // Add gap

                // Restore hidden state
                hiddenEntries.forEach(entry => {
                    entry.style.display = 'none';
                });

                return Math.max(1, Math.floor(availableWidth / avgEntryWidth));
            }

            /**
             * Update taskbar row visibility and navigation
             */
            function updateTaskbarRows() {
                // Prevent recursive updates
                if (taskbarUpdateInProgress) return;
                taskbarUpdateInProgress = true;

                try {
                    const taskbar = document.getElementById('taskbar');
                    const nav = document.getElementById('taskbarNav');
                    const indicator = document.getElementById('taskbarNavIndicator');
                    const upBtn = document.getElementById('taskbarNavUp');
                    const downBtn = document.getElementById('taskbarNavDown');

                    if (!taskbar || !nav) return;

                    // Purge legacy disabled entries if any stale code created them.
                    taskbar.querySelectorAll('.taskbar-entry[data-panel-id]').forEach((entry) => {
                        const id = entry.getAttribute('data-panel-id') || '';
                        if (isLegacyPanelDisabled(id)) {
                            entry.remove();
                        }
                    });
                    updateTaskbarActiveState();

                    const entries = Array.from(taskbar.querySelectorAll('.taskbar-entry'));
                    const totalEntries = entries.length;

                    if (totalEntries === 0) {
                        nav.classList.remove('visible');
                        return;
                    }

                    const taskbarSettings = getTaskbarSettings();
                    const navMode = document.body.dataset.taskbarNavMode || taskbarSettings.navMode;

                    if (navMode === 'never') {
                        nav.classList.remove('visible');
                        taskbarCurrentRow = 0;
                        entries.forEach((entry) => {
                            entry.style.display = '';
                        });
                        if (indicator) indicator.textContent = '1/1';
                        if (upBtn) upBtn.disabled = true;
                        if (downBtn) downBtn.disabled = true;
                        return;
                    }

                    // Calculate capacity (temporarily shows all entries to measure)
                    if (verticalBar()) nav.classList.remove('visible');
                    taskbarEntriesPerRow = calculateTaskbarCapacity();
                    taskbarTotalRows = Math.ceil(totalEntries / taskbarEntriesPerRow);

                    // Show/hide navigation based on overflow
                    if (navMode === 'always' || taskbarTotalRows > 1) {
                        nav.classList.add('visible');
                        if (verticalBar()) {
                            taskbarEntriesPerRow = calculateTaskbarCapacity();
                            taskbarTotalRows = Math.ceil(totalEntries / taskbarEntriesPerRow);
                        }
                    } else {
                        nav.classList.remove('visible');
                        taskbarCurrentRow = 0;
                    }

                    // Clamp current row to valid range
                    taskbarCurrentRow = Math.max(0, Math.min(taskbarCurrentRow, taskbarTotalRows - 1));

                    // Update indicator
                    if (indicator) {
                        indicator.textContent = `${taskbarCurrentRow + 1}/${taskbarTotalRows}`;
                    }

                    // Update button states
                    if (upBtn) {
                        upBtn.disabled = taskbarCurrentRow === 0;
                    }
                    if (downBtn) {
                        downBtn.disabled = taskbarCurrentRow >= taskbarTotalRows - 1;
                    }

                    // Show/hide entries based on current row
                    const startIndex = taskbarCurrentRow * taskbarEntriesPerRow;
                    const endIndex = startIndex + taskbarEntriesPerRow;

                    entries.forEach((entry, index) => {
                        if (index >= startIndex && index < endIndex) {
                            entry.style.display = '';
                        } else {
                            entry.style.display = 'none';
                        }
                    });
                } finally {
                    taskbarUpdateInProgress = false;
                }
            }

            /**
             * Navigate to previous taskbar row
             */
            function taskbarRowUp() {
                if (taskbarCurrentRow > 0) {
                    taskbarCurrentRow--;
                    updateTaskbarRows();
                }
            }

            /**
             * Navigate to next taskbar row
             */
            function taskbarRowDown() {
                if (taskbarCurrentRow < taskbarTotalRows - 1) {
                    taskbarCurrentRow++;
                    updateTaskbarRows();
                }
            }

            /**
             * Initialize taskbar row navigation
             */
            function initTaskbarRowNavigation() {
                const upBtn = document.getElementById('taskbarNavUp');
                const downBtn = document.getElementById('taskbarNavDown');

                if (upBtn) {
                    upBtn.addEventListener('click', taskbarRowUp);
                }
                if (downBtn) {
                    downBtn.addEventListener('click', taskbarRowDown);
                }

                // Update on window resize (debounced)
                let resizeTimeout;
                window.addEventListener('resize', () => {
                    clearTimeout(resizeTimeout);
                    resizeTimeout = setTimeout(updateTaskbarRows, 150);
                });

                // Observe taskbar for changes (entries added/removed)
                const taskbar = document.getElementById('taskbar');
                if (taskbar) {
                    const observer = new MutationObserver(() => {
                        // Debounce updates
                        clearTimeout(taskbar._rowUpdateTimeout);
                        taskbar._rowUpdateTimeout = setTimeout(updateTaskbarRows, 50);
                    });
                    observer.observe(taskbar, { childList: true });
                }

                // Initial update
                updateTaskbarRows();
            }

            // Initialize taskbar row navigation when DOM is ready
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', initTaskbarRowNavigation);
            } else {
                initTaskbarRowNavigation();
            }

            // === TASKBAR DRAG AND DROP REORDERING ===

            let taskbarDraggedEntry = null;

            /**
             * Setup drag handlers on a taskbar entry
             * @param {HTMLElement} entry - The taskbar entry element
             */
            function setupTaskbarEntryDrag(entry) {
                entry.draggable = true;

                entry.addEventListener('dragstart', (e) => {
                    taskbarDraggedEntry = entry;
                    entry.classList.add('dragging');
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', entry.getAttribute('data-panel-id'));
                });

                entry.addEventListener('dragend', () => {
                    entry.classList.remove('dragging');
                    taskbarDraggedEntry = null;
                    // Remove all drag-over classes
                    document.querySelectorAll('.taskbar-entry.drag-over, .taskbar-entry.drag-over-right').forEach(el => {
                        el.classList.remove('drag-over');
                        el.classList.remove('drag-over-right');
                    });
                });

                entry.addEventListener('dragover', (e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';

                    if (!taskbarDraggedEntry || taskbarDraggedEntry === entry) return;

                    const insertBefore = beforeMidpoint(e, entry);

                    // Remove previous indicators
                    document.querySelectorAll('.taskbar-entry.drag-over, .taskbar-entry.drag-over-right').forEach(el => {
                        el.classList.remove('drag-over');
                        el.classList.remove('drag-over-right');
                    });

                    // Add appropriate indicator
                    if (insertBefore) {
                        entry.classList.add('drag-over');
                    } else {
                        entry.classList.add('drag-over-right');
                    }
                });

                entry.addEventListener('dragleave', () => {
                    entry.classList.remove('drag-over');
                    entry.classList.remove('drag-over-right');
                });

                entry.addEventListener('drop', (e) => {
                    e.preventDefault();
                    entry.classList.remove('drag-over');
                    entry.classList.remove('drag-over-right');

                    if (!taskbarDraggedEntry || taskbarDraggedEntry === entry) return;

                    const taskbar = document.getElementById('taskbar');
                    if (!taskbar) return;

                    // Determine drop position based on mouse position
                    const insertBefore = beforeMidpoint(e, entry);

                    // Move the dragged entry
                    if (insertBefore) {
                        taskbar.insertBefore(taskbarDraggedEntry, entry);
                    } else {
                        // Insert after the target entry
                        const nextSibling = entry.nextSibling;
                        if (nextSibling) {
                            taskbar.insertBefore(taskbarDraggedEntry, nextSibling);
                        } else {
                            taskbar.appendChild(taskbarDraggedEntry);
                        }
                    }

                    // Update row visibility after reordering
                    updateTaskbarRows();
                });
            }

            /**
             * Initialize drag handlers on all existing taskbar entries
             */
            function initTaskbarDragDrop() {
                document.querySelector('.app-header')?.addEventListener('pointerdown', startBarMove);
                const taskbar = document.getElementById('taskbar');
                if (!taskbar) return;

                // Setup drag on existing entries
                taskbar.querySelectorAll('.taskbar-entry').forEach(entry => {
                    if (!entry.hasAttribute('draggable')) {
                        setupTaskbarEntryDrag(entry);
                    }
                });

                // Observe for new entries to add drag handlers
                const observer = new MutationObserver((mutations) => {
                    mutations.forEach(mutation => {
                        mutation.addedNodes.forEach(node => {
                            if (node.nodeType === 1 && node.classList.contains('taskbar-entry')) {
                                if (!node.hasAttribute('draggable')) {
                                    setupTaskbarEntryDrag(node);
                                }
                            }
                        });
                    });
                });
                observer.observe(taskbar, { childList: true });
            }

            // Initialize drag-drop when DOM is ready
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', initTaskbarDragDrop);
            } else {
                initTaskbarDragDrop();
            }

            // Expose taskbar functions globally
            window.updateTaskbarEntry = updateTaskbarEntry;
            window.removeTaskbarEntry = removeTaskbarEntry;
            window.updateTaskbarActiveState = updateTaskbarActiveState;
            window.hasTaskbarEntry = hasTaskbarEntry;
            window.updateTaskbarRows = updateTaskbarRows;
            window.setupTaskbarEntryDrag = setupTaskbarEntryDrag;

            // Get all panel zoom levels from localStorage

            installedApi = Object.freeze({
                updateRows: updateTaskbarRows,
                setupEntryDrag: setupTaskbarEntryDrag,
                rowUp: taskbarRowUp,
                rowDown: taskbarRowDown
            });
            return installedApi;
        }
    });
})(window);
