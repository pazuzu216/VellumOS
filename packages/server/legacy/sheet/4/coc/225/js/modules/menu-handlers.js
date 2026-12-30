// ===== MENU HANDLERS MODULE =====
// Extracted from app.js for better code organization

(function() {
    'use strict';

document.addEventListener('DOMContentLoaded', () => {
    // System switching UI is disabled in 222.
});

// ===== START MENU SEARCH =====
document.addEventListener('DOMContentLoaded', () => {
    const searchInput = document.getElementById('startMenuSearch');
    const startDropdown = document.querySelector('.start-dropdown');
    if (!searchInput || !startDropdown) return;

    // Static start-menu actions (dynamic windows/apps are added at search time)
    const staticMenuItems = [
        { id: 'toggleSheetFront', label: 'Sheet - Front Page', icon: 'sheet-front' },
        { id: 'toggleSheetBack', label: 'Sheet - Back Page', icon: 'sheet-back' },
        { id: 'toggleMonsterSheet', label: 'Sheet - Monster', icon: 'sheet-monster' },
        { id: 'toggleChat', label: 'Chat', icon: 'chat' },
        { id: 'toggleCalculatorPanel', label: 'Calculator', icon: 'calculator' },
        { id: 'toggleNotepadPanel', label: 'Notepad', icon: 'notepad' },
        { id: 'togglePaintPanel', label: 'Paint', icon: 'paint' },
        { id: 'toggleWebBrowserPanel', label: 'Web Browser', icon: 'view' },
        { id: 'togglePdfReaderPanel', label: 'PDF Reader', icon: 'shortcut-pdf' },
        { id: 'toggleMediaPlayerPanel', label: 'Media Player', icon: 'shortcut-video' },
        { id: 'toggleGraphicsProbePanel', label: 'Graphics Probe', icon: 'view' },
        { id: 'openDocumentsFolder', label: 'Documents', icon: 'file' },
        { id: 'recoverAllWindows', label: 'Hent alle vinduer tilbake', icon: 'reset-windows' },
        { id: 'toggleRawCommand', label: 'Raw Command Mode', icon: 'raw-command' },
        { id: 'sendSheetToKeeper', label: 'Send Sheet to Keeper', icon: 'send-sheet' },
        { id: 'sendSheetToPlayer', label: 'Send Sheet to Player', icon: 'send-sheet' },
        { id: 'toggleCombatPanel', label: 'Combat Sheet', icon: 'initiative' },
        { id: 'toggleRulesCalculatorPanel', label: 'Rules Calculator', icon: 'help' },
        { id: 'createCharacterWizard', label: 'Create Investigator Wizard', icon: 'wizard' },
        { id: 'newCharacterBtn', label: 'New Character', icon: 'new-character' },
        { id: 'deleteCharacterBtn', label: 'Delete Character', icon: 'delete-character' },
        { id: 'saveBtn', label: 'Save to File', icon: 'save-file' },
        { id: 'printBtn', label: 'Print', icon: 'print' },
        { id: 'importTextBtn', label: 'Import from Text', icon: 'import-text' },
        { id: 'exportTextBtn', label: 'Export to Text', icon: 'export-text' },
        { id: 'toggleFontSettings', label: 'Font Settings', icon: 'font-settings' },
        { id: 'toggleColorSettings', label: 'Color Settings', icon: 'color-settings' },
        { id: 'openTaskbarSettings', label: 'Taskbar Settings', icon: 'view' },
        { id: 'openWindowTopSettings', label: 'Window Title Bar Settings', icon: 'settings' },
        { id: 'openMousePointerSettings', label: 'Mouse Pointer Settings', icon: 'settings' },
        { id: 'openThemeSettings', label: 'Theme Configuration', icon: 'settings' },
        { id: 'toggleWallpaperSettings', label: 'Wallpaper Settings', icon: 'wallpaper' },
        { id: 'toggleScreensaverSettings', label: 'Screen Saver Settings', icon: 'screensaver' },
        { id: 'toggleRoomManagerPanel', label: 'Room Manager', icon: 'settings' },
        { id: 'openAbout', label: 'About', icon: 'about' },
        { id: 'showHelp', label: 'Help', icon: 'help' },
        { id: 'openAppManagerBtn', label: 'App Manager', icon: 'programs' },
        { id: 'openAppStoreBtn', label: 'App Store', icon: 'programs' },
        { id: 'toggleRemoteDesktopViewer', label: 'Remote Desktop (Support)', icon: 'programs' },
        { id: 'toggleRemoteDesktopSettings', label: 'Remote Desktop Settings', icon: 'settings' }
    ];

    // Create search results container
    const resultsContainer = document.createElement('div');
    resultsContainer.className = 'start-search-results';
    searchInput.parentElement.after(resultsContainer);

    let renderedResults = [];

    function escapeHtml(text) {
        return String(text || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getMenuIconPath(iconName) {
        if (typeof window.getSystemIconPath === 'function') {
            return window.getSystemIconPath(iconName || 'programs');
        }
        return 'icons/menu/' + (iconName || 'programs') + '.svg';
    }

    function collectStaticMenuEntries() {
        return staticMenuItems.map(item => ({
            key: 'menu:' + item.id,
            label: item.label,
            detail: item.id,
            icon: item.icon || 'programs',
            source: 'menu',
            recentScore: 0,
            onSelect: () => {
                const btn = document.getElementById(item.id);
                if (btn) btn.click();
            }
        }));
    }

    function collectInstalledAppEntries() {
        if (typeof window.getInstalledApps !== 'function') return [];
        const apps = (typeof window.getVisibleInstalledApps === 'function')
            ? (window.getVisibleInstalledApps() || [])
            : (window.getInstalledApps() || []);
        const entries = [];
        for (let i = 0; i < apps.length; i += 1) {
            const app = apps[i];
            if (!app || !app.id) continue;
            entries.push({
                key: 'app:' + app.id,
                label: app.name || app.id,
                detail: app.description || app.id,
                iconUrl: app.icon || '',
                icon: 'programs',
                source: 'app',
                recentScore: 0,
                onSelect: () => {
                    if (typeof window.launchInstalledApp === 'function') {
                        window.launchInstalledApp(app.id);
                    }
                }
            });
        }
        return entries;
    }

    function collectTaskbarWindowEntries() {
        const taskbar = document.getElementById('taskbar');
        if (!taskbar) return [];
        const nodes = Array.from(taskbar.querySelectorAll('.taskbar-entry[data-panel-id]'));
        const total = nodes.length;
        const entries = [];

        for (let i = 0; i < total; i += 1) {
            const node = nodes[i];
            const panelId = (node.getAttribute('data-panel-id') || '').trim();
            if (!panelId) continue;

            const titleEl = node.querySelector('.taskbar-entry-title');
            const title = (titleEl ? titleEl.textContent : node.getAttribute('data-taskbar-title')) || panelId;
            const iconImg = node.querySelector('.taskbar-icon');
            const isActive = node.classList.contains('active');

            entries.push({
                key: 'window:' + panelId,
                label: title.trim(),
                detail: panelId,
                iconUrl: iconImg && iconImg.getAttribute('src') ? iconImg.getAttribute('src') : '',
                icon: 'programs',
                source: 'window',
                recentScore: (total - i) * 6 + (isActive ? 40 : 0),
                onSelect: () => window.activateTaskbarWindow(node)
            });
        }
        return entries;
    }

    function collectSearchItems() {
        const merged = [];
        const bestByKey = new Map();
        const all = []
            .concat(collectTaskbarWindowEntries())
            .concat(collectInstalledAppEntries())
            .concat(collectStaticMenuEntries());

        for (let i = 0; i < all.length; i += 1) {
            const item = all[i];
            if (!item || !item.key || !item.label) continue;
            const existing = bestByKey.get(item.key);
            if (!existing || (item.recentScore || 0) > (existing.recentScore || 0)) {
                bestByKey.set(item.key, item);
            }
        }

        bestByKey.forEach(item => merged.push(item));
        return merged;
    }

    function computeMatchScore(item, lowerQuery) {
        const label = (item.label || '').toLowerCase();
        const detail = (item.detail || '').toLowerCase();
        let score = 0;

        if (label === lowerQuery) score += 260;
        else if (label.startsWith(lowerQuery)) score += 180;
        else if (label.includes(lowerQuery)) score += 120;

        if (detail.startsWith(lowerQuery)) score += 80;
        else if (detail.includes(lowerQuery)) score += 50;

        if (item.source === 'window') score += 12;
        score += Math.floor((item.recentScore || 0) * 0.2);
        return score;
    }

    function runSearch(query) {
        const lowerQuery = query.trim().toLowerCase();
        if (!lowerQuery) return [];

        const scored = [];
        const items = collectSearchItems();
        for (let i = 0; i < items.length; i += 1) {
            const item = items[i];
            const score = computeMatchScore(item, lowerQuery);
            if (score > 0) scored.push({ item, score });
        }

        scored.sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            return a.item.label.localeCompare(b.item.label);
        });

        return scored.slice(0, 24).map(entry => entry.item);
    }

    function executeSearchResult(index) {
        const item = renderedResults[index];
        if (!item || typeof item.onSelect !== 'function') return;
        item.onSelect();
        closeStartMenu();
    }

    function showSearchResults(query) {
        renderedResults = runSearch(query);
        if (renderedResults.length === 0) {
            if (!query.trim()) {
                hideSearchResults();
                return;
            }
            resultsContainer.innerHTML = '<div class="start-search-no-results">No results found</div>';
            resultsContainer.classList.add('active');
            hideMenuSubmenus();
            return;
        }

        resultsContainer.innerHTML = renderedResults.map((item, idx) => {
            const iconPath = item.iconUrl || getMenuIconPath(item.icon);
            return `
                <div class="start-search-result" data-result-index="${idx}">
                    <img class="menu-icon" src="${escapeHtml(iconPath)}" alt="">
                    <span>${highlightMatch(item.label, query)}</span>
                </div>
            `;
        }).join('');

        // Add click handlers
        resultsContainer.querySelectorAll('.start-search-result').forEach(result => {
            result.addEventListener('click', () => {
                const idx = Number(result.dataset.resultIndex);
                if (!Number.isNaN(idx)) executeSearchResult(idx);
            });
        });

        resultsContainer.classList.add('active');
        hideMenuSubmenus();
    }

    function highlightMatch(text, query) {
        const safeText = escapeHtml(text);
        const lowerText = String(text || '').toLowerCase();
        const lowerQuery = String(query || '').toLowerCase();
        const index = lowerText.indexOf(lowerQuery);
        if (index === -1) return safeText;
        const before = escapeHtml(String(text || '').substring(0, index));
        const match = escapeHtml(String(text || '').substring(index, index + query.length));
        const after = escapeHtml(String(text || '').substring(index + query.length));
        return before + '<strong>' + match + '</strong>' + after;
    }

    function hideSearchResults() {
        resultsContainer.classList.remove('active');
        resultsContainer.innerHTML = '';
        renderedResults = [];
        showMenuSubmenus();
    }

    function hideMenuSubmenus() {
        // Hide the regular menu items when showing search results
        const menuItems = startDropdown.querySelectorAll(':scope > .menu-submenu-item, :scope > .menu-separator');
        menuItems.forEach(item => {
            if (!item.classList.contains('start-search-container') &&
                !item.classList.contains('start-search-results')) {
                item.style.display = 'none';
            }
        });
    }

    function showMenuSubmenus() {
        // Show the regular menu items
        const menuItems = startDropdown.querySelectorAll(':scope > .menu-submenu-item, :scope > .menu-separator');
        menuItems.forEach(item => {
            item.style.display = '';
        });
    }

    function closeStartMenu() {
        if (typeof window.closeVellumStartMenu === 'function') {
            window.closeVellumStartMenu();
            return;
        }
        startDropdown.classList.remove('show', 'open');
        startDropdown.style.display = '';
        const startMenuItem = document.querySelector('.start-menu-item');
        if (startMenuItem) {
            startMenuItem.classList.remove('active', 'open');
        }
        searchInput.value = '';
        hideSearchResults();
    }

    // Search input handler
    searchInput.addEventListener('input', (e) => {
        showSearchResults(e.target.value);
    });

    // Keyboard navigation
    searchInput.addEventListener('keydown', (e) => {
        const results = resultsContainer.querySelectorAll('.start-search-result');
        const activeResult = resultsContainer.querySelector('.start-search-result.active');

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!activeResult && results.length > 0) {
                results[0].classList.add('active');
            } else if (activeResult && activeResult.nextElementSibling) {
                activeResult.classList.remove('active');
                activeResult.nextElementSibling.classList.add('active');
            }
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (activeResult && activeResult.previousElementSibling) {
                activeResult.classList.remove('active');
                activeResult.previousElementSibling.classList.add('active');
            }
        } else if (e.key === 'Enter') {
            e.preventDefault();
            const toClick = activeResult || results[0];
            if (toClick) {
                const idx = Number(toClick.getAttribute('data-result-index'));
                if (!Number.isNaN(idx)) executeSearchResult(idx);
            }
        } else if (e.key === 'Escape') {
            searchInput.value = '';
            hideSearchResults();
        }
    });

    // Clear search when menu closes
    document.addEventListener('click', (e) => {
        if (!startDropdown.contains(e.target) && !e.target.closest('.start-menu-item')) {
            searchInput.value = '';
            hideSearchResults();
        }
    });

    // Focus search when menu opens
    const startButton = document.querySelector('.start-button');
    if (startButton) {
        startButton.addEventListener('click', () => {
            setTimeout(() => {
                if (document.querySelector('.start-menu-item.active')) {
                    searchInput.focus();
                }
            }, 50);
        });
    }
});

// FIX: Sanity Input Handler to prevent off-by-one errors (0 checking 1-4)
document.addEventListener('DOMContentLoaded', () => {
    const sanInput = document.getElementById('sanCurrent');
    if (sanInput) {
        sanInput.addEventListener('input', (e) => {
            const val = parseInt(e.target.value);
            if (!isNaN(val)) {
                // Correctly check 0 to val
                for (let i = 0; i <= 99; i++) {
                    const cb = document.getElementById('san_' + i);
                    if (cb) cb.checked = (i <= val);

                    // Handle duplicates (4th Ed permanent grid)
                    const permCb = document.getElementById('san_' + i + '_permanent');
                    if (permCb) permCb.checked = (i <= val);
                }
            }
        });
    }
});

// ==========================================
// 4E SANITY LOGIC (FINAL V20 - Cooldown)
// ==========================================
window.setup4eLogicFinal = function () {
    if (window.is4eLogicActiveV20) return;
    window.is4eLogicActiveV20 = true;

    // 1. CSS INJECTION (Dark Mode Aware)
    const styleId = 'coc-4e-draggable-style';
    if (!document.getElementById(styleId)) {
        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
            .sanity-alert-panel {
                position: fixed;
                width: 400px;
                background: var(--panel-bg, #ffffff);
                color: var(--text-primary, #333);
                border-radius: 10px;
                box-shadow: 0 4px 20px rgba(0,0,0,0.4);
                z-index: 10000;
                overflow: hidden;
                font-family: inherit;
                border: 1px solid var(--border-color, #ccc);
            }
            .sanity-alert-header {
                background: #FFD700;
                color: #333; 
                padding: 12px 15px;
                display: flex;
                justify-content: space-between;
                align-items: center;
                cursor: move;
                font-weight: bold;
                font-size: 16px;
                border-bottom: 1px solid rgba(0,0,0,0.1);
            }
            .sanity-alert-header button {
                background: none;
                border: none;
                font-size: 40px; 
                cursor: pointer;
                color: #333;
                line-height: 0.6;
                padding: 0 5px;
            }
            .sanity-alert-content {
                padding: 20px;
                color: var(--text-primary, #333);
            }
            .sanity-alert-btn {
                padding: 8px 20px;
                background: var(--bg-secondary, #fff);
                color: var(--text-primary, #333);
                border: 1px solid var(--border-color, #ccc);
                border-radius: 4px;
                cursor: pointer;
                font-weight: bold;
                margin-top: 15px;
            }
            .sanity-alert-btn:hover { 
                background: var(--bg-tertiary, #f0f0f0); 
            }
        `;
        document.head.appendChild(style);
    }

    // 2. DRAGGABLE WINDOW
    window.spawnSanityWarning = function (title, htmlContent) {
        if (document.getElementById('sanity-alert-window')) return;

        const panel = document.createElement('div');
        panel.id = 'sanity-alert-window';
        panel.className = 'sanity-alert-panel';
        panel.style.top = '100px';
        panel.style.left = (window.innerWidth / 2 - 200) + 'px';

        panel.innerHTML = `
            <div class="sanity-alert-header" id="sanity-alert-header">
                <span>${title}</span>
                <button onclick="document.getElementById('sanity-alert-window').remove()">&times;</button>
            </div>
            <div class="sanity-alert-content">
                ${htmlContent}
            </div>
        `;
        document.body.appendChild(panel);

        const header = panel.querySelector('#sanity-alert-header');
        let isDragging = false;
        let startX, startY, initialLeft, initialTop;

        header.addEventListener('mousedown', (e) => {
            isDragging = true;
            startX = e.clientX;
            startY = e.clientY;
            initialLeft = panel.offsetLeft;
            initialTop = panel.offsetTop;
            header.style.cursor = 'grabbing';
            document.addEventListener('mousemove', onMouseMove);
            document.addEventListener('mouseup', onMouseUp);
        });

        function onMouseMove(e) {
            if (!isDragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            panel.style.left = (initialLeft + dx) + 'px';
            panel.style.top = (initialTop + dy) + 'px';
        }

        function onMouseUp() {
            isDragging = false;
            header.style.cursor = 'move';
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
        }
    };

    // 3. LOGIC
    if (typeof window.chat !== 'function') window.chat = () => {};

    window.updateSanCheckboxes = function (val) {
        val = parseInt(val) || 0;
        // Check for all 7e variants
        const is7e = document.body.classList.contains('system-coc-7e') ||
                     document.body.classList.contains('system-coc-7e-1920') ||
                     document.body.classList.contains('system-coc-7e-modern');

        // In 7e mode, SAN field and sanity_ checkboxes are INDEPENDENT
        // Don't sync sanity_ checkboxes to SAN field - they track different values
        // sanity_ checkboxes are saved/restored separately via setAllFields()
        if (is7e) {
            return;
        }

        for (let i = 0; i <= 99; i++) {
            const box = document.getElementById('sanity_' + i);
            if (box) {
                box.checked = (i === val);
                box.classList.remove('san-top');
            }
            const boxLegacy = document.getElementById('san_' + i);
            if (boxLegacy) boxLegacy.checked = (i === val);
        }
    };

    // ===========================================
    // 7TH EDITION LUCK GRID LOGIC
    // ===========================================

    // Calculate luck costs for improving a roll to each success level
    // Returns object with costs for each level player can afford
    // { toRegular: cost, toHard: cost, toExtreme: cost } (only includes affordable ones)
    function calculateLuckSpendOptions(lastRoll, currentLuck) {
        if (!lastRoll || typeof lastRoll.actualRoll !== 'number' || typeof lastRoll.skillValue !== 'number') {
            return null;
        }

        // Don't allow spending luck on Luck or Sanity rolls
        const skillName = (lastRoll.skillName || '').toLowerCase();
        if (skillName === 'luck' || skillName === 'sanity' || skillName.includes('luck regain')) {
            return null;
        }

        // Check if roll is recent (within 10 minutes)
        const rollAge = Date.now() - (lastRoll.timestamp || 0);
        if (rollAge > 10 * 60 * 1000) {
            return null;
        }

        const { actualRoll, skillValue, successLevel } = lastRoll;
        const halfSkill = Math.floor(skillValue / 2);
        const fifthSkill = Math.floor(skillValue / 5);

        const options = {};

        // Calculate cost to each level (luck spent = actualRoll - threshold)
        // Only offer levels that are improvements over current level

        if (successLevel === 'fail') {
            // Failed roll: can improve to regular, hard, or extreme
            const costToRegular = actualRoll - skillValue;
            if (costToRegular > 0 && costToRegular <= currentLuck) {
                options.toRegular = costToRegular;
            }
            const costToHard = actualRoll - halfSkill;
            if (costToHard > 0 && costToHard <= currentLuck && halfSkill > 0) {
                options.toHard = costToHard;
            }
            const costToExtreme = actualRoll - fifthSkill;
            if (costToExtreme > 0 && costToExtreme <= currentLuck && fifthSkill > 0) {
                options.toExtreme = costToExtreme;
            }
        } else if (successLevel === 'regular') {
            // Regular success: can improve to hard or extreme
            const costToHard = actualRoll - halfSkill;
            if (costToHard > 0 && costToHard <= currentLuck && halfSkill > 0) {
                options.toHard = costToHard;
            }
            const costToExtreme = actualRoll - fifthSkill;
            if (costToExtreme > 0 && costToExtreme <= currentLuck && fifthSkill > 0) {
                options.toExtreme = costToExtreme;
            }
        } else if (successLevel === 'hard') {
            // Hard success: can only improve to extreme
            const costToExtreme = actualRoll - fifthSkill;
            if (costToExtreme > 0 && costToExtreme <= currentLuck && fifthSkill > 0) {
                options.toExtreme = costToExtreme;
            }
        }
        // extreme and crit already best - no options

        return Object.keys(options).length > 0 ? options : null;
    }

    // Add luck spend options to a context menu
    // Exposed globally for use by player-rolls.js skill/stat context menus
    window.addLuckSpendOptionsToMenu = addLuckSpendOptionsToMenu;
    function addLuckSpendOptionsToMenu(menu, afterElement, closeMenuCallback) {
        const lastRoll = window.lastPlayerRoll;
        const luckField = document.getElementById('luck');
        const currentLuck = parseInt(luckField?.value) || 0;

        const options = calculateLuckSpendOptions(lastRoll, currentLuck);
        if (!options) return;

        // Add separator
        const separator = document.createElement('div');
        separator.style.cssText = 'border-top: 1px solid #444; margin: 4px 0;';
        if (afterElement.nextSibling) {
            menu.insertBefore(separator, afterElement.nextSibling);
        } else {
            menu.appendChild(separator);
        }

        // Add header for spend options
        const header = document.createElement('div');
        header.textContent = `💰 Spend Luck (${lastRoll.skillName})`;
        header.style.cssText = 'padding: 6px 12px; color: #999; font-size: 12px; font-style: italic;';
        if (separator.nextSibling) {
            menu.insertBefore(header, separator.nextSibling);
        } else {
            menu.appendChild(header);
        }

        let lastInserted = header;

        // Helper to create spend option
        function createSpendOption(label, cost, targetLevel) {
            const option = document.createElement('div');
            option.textContent = `↑ ${label} (-${cost} Luck)`;
            option.style.cssText = 'padding: 8px 12px; cursor: pointer; color: #e0e0e0;';
            option.onmouseover = () => option.style.background = '#444';
            option.onmouseout = () => option.style.background = '';
            option.onclick = function () {
                closeMenuCallback();
                spendLuckForSuccess(cost, targetLevel, lastRoll.skillName);
            };
            return option;
        }

        // Add options in order (regular < hard < extreme)
        if (options.toRegular) {
            const opt = createSpendOption('Regular Success', options.toRegular, 'regular');
            if (lastInserted.nextSibling) {
                menu.insertBefore(opt, lastInserted.nextSibling);
            } else {
                menu.appendChild(opt);
            }
            lastInserted = opt;
        }
        if (options.toHard) {
            const opt = createSpendOption('Hard Success', options.toHard, 'hard');
            if (lastInserted.nextSibling) {
                menu.insertBefore(opt, lastInserted.nextSibling);
            } else {
                menu.appendChild(opt);
            }
            lastInserted = opt;
        }
        if (options.toExtreme) {
            const opt = createSpendOption('Extreme Success', options.toExtreme, 'extreme');
            if (lastInserted.nextSibling) {
                menu.insertBefore(opt, lastInserted.nextSibling);
            } else {
                menu.appendChild(opt);
            }
            lastInserted = opt;
        }
    }

    // Spend luck to improve a roll and notify keeper
    function spendLuckForSuccess(cost, targetLevel, skillName) {
        const luckField = document.getElementById('luck');
        if (!luckField) return;

        const currentLuck = parseInt(luckField.value) || 0;
        if (cost > currentLuck) {
            showCustomAlert('Not enough Luck points!', {
                title: 'Insufficient Luck',
                type: 'warning',
                icon: '🍀'
            });
            return;
        }

        // Deduct luck
        const newLuck = currentLuck - cost;
        luckField.value = newLuck;

        // Update luck checkboxes
        if (typeof window.updateLuckCheckboxes === 'function') {
            window.updateLuckCheckboxes(newLuck);
        }

        // Trigger auto-save
        if (typeof autoSave === 'function') {
            autoSave();
        }

        // Format level name for display
        const levelNames = {
            regular: 'Regular',
            hard: 'Hard',
            extreme: 'Extreme'
        };
        const levelName = levelNames[targetLevel] || targetLevel;

        // Show confirmation dialog
        showCustomAlert(`Spent ${cost} Luck on "${skillName}"\nNew success level: ${levelName}\nRemaining Luck: ${newLuck}`, {
            title: 'Luck Spent!',
            type: 'success',
            icon: '🍀'
        });

        // Send message to Keeper (SL)
        const characterName = getCharacterNameFromForm ? getCharacterNameFromForm() : 'Unknown';
        const message = `LUCK SPEND: ${characterName} spent ${cost} Luck to improve "${skillName}" to ${levelName} success. (Luck: ${currentLuck} → ${newLuck})`;

        // Try to send as chat message to SL/Keeper
        if (typeof window.sendChatMessageProgrammatic === 'function') {
            window.sendChatMessageProgrammatic(message, 'SL', true).catch(() => {});
        } else if (typeof window.rollDiceOnServer === 'function') {
            // Fallback: send as a "roll" that will be visible in logs
            window.rollDiceOnServer(`"LUCK SPEND: ${skillName} → ${levelName}"0`);
        }

        // Clear the last roll so it can't be spent again
        window.lastPlayerRoll = null;
    }

    // Regain Luck: Roll luck on server, if failed add 1D10 (max 99)
    async function regainLuck() {
        const luckField = document.getElementById('luck');
        if (!luckField) return;

        const currentLuck = parseInt(luckField.value) || 0;
        const playerName = typeof window.getPlayerName === 'function' ? window.getPlayerName() : '';

        // Send luck roll to server and wait for result
        // This uses a Promise-based approach to capture the server's roll result
        try {
            // Roll luck on server
            const luckRollResult = await new Promise((resolve, reject) => {
                const timeoutId = setTimeout(() => {
                    delete window.pendingLuckRegainRoll;
                    reject(new Error('Luck roll timeout'));
                }, 10000);

                // Store resolver for this specific roll
                window.pendingLuckRegainRoll = {
                    resolve: (result) => {
                        clearTimeout(timeoutId);
                        resolve(result);
                        delete window.pendingLuckRegainRoll;
                    },
                    timestamp: Date.now(),
                    playerName: playerName
                };

                // Send roll to server
                if (typeof window.rollDiceOnServer === 'function') {
                    window.rollDiceOnServer(`"Luck Regain"${currentLuck}`);
                } else {
                    delete window.pendingLuckRegainRoll;
                    reject(new Error('rollDiceOnServer not available'));
                }
            });

            // Parse the result - positive = success, negative = failure
            const result = parseInt(luckRollResult) || 0;
            const luckRollSucceeded = result >= 0;

            if (luckRollSucceeded) {
                // Luck roll succeeded (positive result) - no luck regained
                showCustomAlert(`Result: ${result}\n\nLuck roll succeeded! No luck regained.\n\n(You only regain luck when the roll fails)`, {
                    title: 'Luck Regain Roll',
                    type: 'info',
                    icon: '🎲'
                });
            } else {
                // Luck roll failed (negative result) - regain 1D10 luck
                // Roll 1D10 on server
                const regainRollResult = await new Promise((resolve, reject) => {
                    const timeoutId = setTimeout(() => {
                        delete window.pendingLuckRegainRoll;
                        reject(new Error('Regain roll timeout'));
                    }, 10000);

                    window.pendingLuckRegainRoll = {
                        resolve: (rollResult) => {
                            clearTimeout(timeoutId);
                            resolve(rollResult);
                            delete window.pendingLuckRegainRoll;
                        },
                        timestamp: Date.now(),
                        playerName: playerName
                    };

                    window.rollDiceOnServer(`"Luck Regain"1D10`);
                });

                const regainAmount = parseInt(regainRollResult) || 0;
                const newLuck = Math.min(99, currentLuck + regainAmount);
                const actualGain = newLuck - currentLuck;

                // Update luck
                luckField.value = newLuck;

                // Update luck checkboxes
                if (typeof window.updateLuckCheckboxes === 'function') {
                    window.updateLuckCheckboxes(newLuck);
                }

                // Trigger auto-save
                if (typeof autoSave === 'function') {
                    autoSave();
                }

                // Show result
                showCustomAlert(`Result: ${result}\n\nLuck roll failed! Regaining luck...\n\nRegain: +${regainAmount}\n\nLuck: ${currentLuck} → ${newLuck} (+${actualGain})`, {
                    title: 'Luck Regained!',
                    type: 'success',
                    icon: '🍀'
                });

                // Send message to Keeper
                const characterName = getCharacterNameFromForm ? getCharacterNameFromForm() : 'Unknown';
                const message = `LUCK REGAIN: ${characterName} failed Luck roll (result ${result}), regained ${actualGain} Luck. (${currentLuck} → ${newLuck})`;

                if (typeof window.sendChatMessageProgrammatic === 'function') {
                    window.sendChatMessageProgrammatic(message, 'SL', true).catch(() => {});
                }
            }
        } catch (error) {
            showCustomAlert('Error rolling dice. Please try again.', {
                title: 'Dice Roll Error',
                type: 'danger',
                icon: '❌'
            });
        }
    }

    // Update luck checkboxes based on luck value
    // Single-select: only the exact value is checked (circle at that value)
    window.updateLuckCheckboxes = function (val) {
        val = parseInt(val) || 0;

        for (let i = 0; i <= 99; i++) {
            const box = document.getElementById('luck_' + i);
            if (box) {
                // Single-select - only the exact value is checked
                box.checked = (i === val);
            }
        }
    };

    // Handler for luck field input - updates checkboxes when luck value changes
    // Defined as named function so it can be added/removed by system-selection.js
    window.handleLuckFieldInput = function () {
        const luckVal = parseInt(this.value) || 0;
        window.updateLuckCheckboxes(luckVal);
    };

    // Reusable Luck context menu - used by luck input, luck grid, and luck roll box
    // getLuckValue: function that returns the current luck value
    // Matches the standard 7e showSkillStatContextMenu format with +/- bonus/penalty dice selector
    function showLuckContextMenu(e, getLuckValue) {
        e.preventDefault();
        e.stopPropagation();

        // Remove any existing context menu
        const existingMenu = document.getElementById('luck-context-menu');
        if (existingMenu) existingMenu.remove();

        const luckValue = getLuckValue();
        const hardValue = Math.floor(luckValue / 2);
        const extremeValue = Math.floor(luckValue / 5);

        // Track bonus/penalty dice (net value: positive = bonus, negative = penalty)
        let netDice = 0;

        // Create context menu (matches showSkillStatContextMenu style)
        const menu = document.createElement('div');
        menu.id = 'luck-context-menu';
        menu.style.cssText = `
            position: fixed;
            left: ${e.clientX}px;
            top: ${e.clientY}px;
            background: #2d2d2d;
            color: #e0e0e0;
            border: 1px solid #555;
            border-radius: 4px;
            box-shadow: 2px 2px 8px rgba(0,0,0,0.4);
            z-index: 10000;
            min-width: 200px;
            font-size: 14px;
        `;

        // === Bonus/Penalty Dice Selector (matches standard 7e style) ===
        const diceSelector = document.createElement('div');
        diceSelector.style.cssText = `
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 8px 12px;
            border-bottom: 1px solid #444;
            background: #383838;
        `;

        const minusBtn = document.createElement('button');
        minusBtn.textContent = '−';
        minusBtn.style.cssText = `
            width: 28px;
            height: 28px;
            font-size: 18px;
            font-weight: bold;
            background: #f44336;
            color: white;
            border: none;
            border-radius: 4px;
            cursor: pointer;
        `;
        minusBtn.title = 'Add Penalty Die';

        const diceDisplay = document.createElement('span');
        diceDisplay.style.cssText = 'font-size: 14px; font-weight: bold; min-width: 100px; text-align: center;';
        diceDisplay.textContent = 'Normal';

        const plusBtn = document.createElement('button');
        plusBtn.textContent = '+';
        plusBtn.style.cssText = `
            width: 28px;
            height: 28px;
            font-size: 18px;
            font-weight: bold;
            background: #4CAF50;
            color: white;
            border: none;
            border-radius: 4px;
            cursor: pointer;
        `;
        plusBtn.title = 'Add Bonus Die';

        const updateDiceDisplay = () => {
            if (netDice === 0) {
                diceDisplay.textContent = 'Normal';
                diceDisplay.style.color = '#e0e0e0';
            } else if (netDice > 0) {
                diceDisplay.textContent = `${netDice} Bonus`;
                diceDisplay.style.color = '#4CAF50';
            } else {
                diceDisplay.textContent = `${Math.abs(netDice)} Penalty`;
                diceDisplay.style.color = '#f44336';
            }
        };

        minusBtn.onclick = (evt) => {
            evt.stopPropagation();
            netDice--;
            updateDiceDisplay();
        };

        plusBtn.onclick = (evt) => {
            evt.stopPropagation();
            netDice++;
            updateDiceDisplay();
        };

        diceSelector.appendChild(minusBtn);
        diceSelector.appendChild(diceDisplay);
        diceSelector.appendChild(plusBtn);
        menu.appendChild(diceSelector);

        // === Roll function that handles bonus/penalty dice ===
        const performRoll = (targetValue, difficultyLevel) => {
            menu.remove();

            // Build the label
            let label = 'Luck';
            if (difficultyLevel === 'hard') label += ' (Hard)';
            else if (difficultyLevel === 'extreme') label += ' (Extreme)';

            if (netDice !== 0) {
                // Add bonus/penalty marker AND skill value to label for display detection
                if (netDice > 0) {
                    label += ` [+${netDice}B@${targetValue}]`;
                } else {
                    label += ` [-${Math.abs(netDice)}P@${targetValue}]`;
                }
                // Roll multiple d10s: |netDice| bonus/penalty dice + 1 standard tens + 1 units
                const totalDice = Math.abs(netDice) + 2;
                if (typeof window.rollDiceOnServer === 'function') {
                    window.rollDiceOnServer(`"${label}"${totalDice}d10`);
                }
            } else {
                // Normal roll on server - d100 vs target
                if (typeof window.rollDiceOnServer === 'function') {
                    window.rollDiceOnServer(`"${label}"${targetValue}`);
                }
            }
        };

        // Roll rows with dice icon (matches standard 7e weapon menu style)
        const makeRollRow = (label, value, difficulty, hasDivider = true) => {
            const row = document.createElement('div');
            row.style.cssText = `
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 8px 12px;
                cursor: pointer;
                ${hasDivider ? 'border-bottom: 1px solid #444;' : ''}
                color: #e0e0e0;
            `;
            const icon = document.createElement('span');
            icon.textContent = '🎲';
            icon.style.cssText = 'font-size: 15px;';
            const text = document.createElement('span');
            text.textContent = `${label} (${value})`;
            row.appendChild(icon);
            row.appendChild(text);
            row.onmouseover = () => row.style.background = '#444';
            row.onmouseout = () => row.style.background = '';
            row.onclick = () => performRoll(value, difficulty);
            return row;
        };

        menu.appendChild(makeRollRow('Roll Luck', luckValue, 'regular'));
        menu.appendChild(makeRollRow('Luck Hard', hardValue, 'hard'));
        menu.appendChild(makeRollRow('Luck Extreme', extremeValue, 'extreme'));

        // Recover Luck option (7e feature - roll against luck, if failed add 1d10)
        const recoverRow = document.createElement('div');
        recoverRow.style.cssText = `
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 8px 12px;
            cursor: pointer;
            border-bottom: 1px solid #444;
            color: #e0e0e0;
        `;
        const recoverIcon = document.createElement('span');
        recoverIcon.textContent = '🔄';
        recoverIcon.style.cssText = 'font-size: 15px;';
        const recoverText = document.createElement('span');
        recoverText.textContent = 'Recover Luck';
        recoverRow.appendChild(recoverIcon);
        recoverRow.appendChild(recoverText);
        recoverRow.onmouseover = () => recoverRow.style.background = '#444';
        recoverRow.onmouseout = () => recoverRow.style.background = '';
        recoverRow.onclick = () => {
            menu.remove();
            regainLuck();
        };
        menu.appendChild(recoverRow);

        // Add luck spend options (if last roll available)
        addLuckSpendOptionsToMenu(menu, recoverRow, () => menu.remove());

        // Help option
        const helpOption = document.createElement('div');
        helpOption.textContent = '? Help';
        helpOption.style.cssText = 'padding: 8px 12px; cursor: pointer; color: #e0e0e0;';
        helpOption.onmouseover = () => helpOption.style.background = '#444';
        helpOption.onmouseout = () => helpOption.style.background = '';
        helpOption.onclick = function () {
            menu.remove();
            if (typeof window.showHelp === 'function') {
                window.showHelp('stat_Luck');
            } else {
                showCustomAlert('Luck is a spendable resource in 7e.\n\n• Spend Luck points to boost dice rolls\n• Each point spent adds 1 to your roll\n• Luck can be recovered between sessions\n• Starting Luck = POW × 5\n\nRecover Luck: Roll against Luck. If failed, regain 1D10 (max 99).\n\nDouble-click or right-click to roll Luck.', {
                    title: 'Luck (7th Edition)',
                    type: 'info',
                    icon: '🍀'
                });
            }
        };
        menu.appendChild(helpOption);

        document.body.appendChild(menu);

        // Adjust position if menu goes off screen
        const rect = menu.getBoundingClientRect();
        if (rect.right > window.innerWidth) {
            menu.style.left = (window.innerWidth - rect.width - 10) + 'px';
        }
        if (rect.bottom > window.innerHeight) {
            menu.style.top = (window.innerHeight - rect.height - 10) + 'px';
        }

        // Close menu when clicking elsewhere
        const closeMenu = function (evt) {
            if (!menu.contains(evt.target)) {
                menu.remove();
                document.removeEventListener('click', closeMenu);
            }
        };
        setTimeout(() => document.addEventListener('click', closeMenu), 10);
    }

    // Sync luck field to checkboxes when luck field changes
    const luckInput = document.getElementById('luck');
    if (luckInput) {
        luckInput.addEventListener('input', window.handleLuckFieldInput);

        // Initial sync
        const initialLuck = parseInt(luckInput.value) || 0;
        window.updateLuckCheckboxes(initialLuck);
    }

    // Setup luck handlers - wrapped in function for dynamic sheet support
    // Can be called from system-selection.js after sheet generation
    window.setupLuckHandlers = function () {
        const luckGrid = document.getElementById('coc7e-luck-grid');
        const luckInput = document.getElementById('luck');
        const luckRollBox = document.getElementById('coc7e-luck-roll-box');

        // Setup luck grid click handler (event delegation)
        if (luckGrid && !luckGrid.dataset.luckHandlersAttached) {
            luckGrid.dataset.luckHandlersAttached = 'true';

            luckGrid.addEventListener('click', function (e) {
                if (e.target.classList.contains('point-checkbox-4e') && e.target.id.startsWith('luck_')) {
                    const match = e.target.id.match(/luck_(\d+)/);
                    if (match) {
                        const clickedVal = parseInt(match[1]);
                        const luckField = document.getElementById('luck');
                        if (luckField) {
                            const currentLuck = parseInt(luckField.value) || 0;

                            // Toggle behavior - clicking same value deselects (sets to 0)
                            if (clickedVal === currentLuck) {
                                luckField.value = 0;
                            } else {
                                luckField.value = clickedVal;
                            }

                            window.updateLuckCheckboxes(parseInt(luckField.value) || 0);

                            // Trigger auto-save
                            if (typeof autoSave === 'function') {
                                autoSave();
                            }
                        }
                    }
                }
            });

        // Right-click context menu for luck grid (7e, 7e-1920, and 7e-modern)
        luckGrid.addEventListener('contextmenu', function (e) {
            if (!document.body.classList.contains('system-coc-7e') &&
                !document.body.classList.contains('system-coc-7e-1920') &&
                !document.body.classList.contains('system-coc-7e-modern')) return;
            if (!e.target.classList.contains('point-checkbox-4e') && !e.target.id.startsWith('luck_')) return;

            // Get luck value from highest checked checkbox
            const getLuckValue = () => {
                for (let i = 99; i >= 0; i--) {
                    const box = document.getElementById('luck_' + i);
                    if (box && box.checked) return i;
                }
                return 0;
            };

            // Use luck context menu with Roll, Recover, Spend, Help options
            showLuckContextMenu(e, getLuckValue);
        });
        }

        // Right-click context menu for luck input field (7e, 7e-1920, and 7e-modern)
        if (luckInput && !luckInput.dataset.luckContextMenuAttached) {
            luckInput.dataset.luckContextMenuAttached = 'true';
            luckInput.addEventListener('contextmenu', function (e) {
                if (!document.body.classList.contains('system-coc-7e') &&
                    !document.body.classList.contains('system-coc-7e-1920') &&
                    !document.body.classList.contains('system-coc-7e-modern')) return;
                showLuckContextMenu(e, () => parseInt(luckInput.value) || 0);
            });
        }

        // Luck Roll Box - Double-click to roll luck (7e, 7e-1920, and 7e-modern)
        if (luckRollBox && !luckRollBox.dataset.luckHandlersAttached) {
            luckRollBox.dataset.luckHandlersAttached = 'true';
            luckRollBox.addEventListener('dblclick', function (e) {
            if (!document.body.classList.contains('system-coc-7e') &&
                !document.body.classList.contains('system-coc-7e-1920') &&
                !document.body.classList.contains('system-coc-7e-modern')) return;
            e.preventDefault();
            if (window.showRollDetectedCursor) window.showRollDetectedCursor();
            // Get luck value from highest checked checkbox
            let rollValue = 0;
            for (let i = 99; i >= 0; i--) {
                const box = document.getElementById('luck_' + i);
                if (box && box.checked) {
                    rollValue = i;
                    break;
                }
            }
            if (typeof window.rollDiceOnServer === 'function') {
                window.rollDiceOnServer(`"Luck"${rollValue}`);
            }
        });

        // Right-click context menu for luck roll box (7e, 7e-1920, and 7e-modern)
        luckRollBox.addEventListener('contextmenu', function (e) {
            if (!document.body.classList.contains('system-coc-7e') &&
                !document.body.classList.contains('system-coc-7e-1920') &&
                !document.body.classList.contains('system-coc-7e-modern')) return;

            // Get luck value from highest checked checkbox
            const getLuckValue = () => {
                for (let i = 99; i >= 0; i--) {
                    const box = document.getElementById('luck_' + i);
                    if (box && box.checked) return i;
                }
                return 0;
            };

            // Use luck context menu with Roll, Recover, Spend, Help options
            showLuckContextMenu(e, getLuckValue);
            });
        }
    }; // End of window.setupLuckHandlers

    // Initialize luck handlers for non-dynamic sheets
    window.setupLuckHandlers();

    // Sanity Roll Box - Double-click to roll sanity (7e, 7e-1920, and 7e-modern)
    const sanityRollBox = document.getElementById('coc7e-sanity-roll-box');
    if (sanityRollBox) {
        sanityRollBox.addEventListener('dblclick', function (e) {
            if (!document.body.classList.contains('system-coc-7e') &&
                !document.body.classList.contains('system-coc-7e-1920') &&
                !document.body.classList.contains('system-coc-7e-modern')) return;
            e.preventDefault();
            if (window.showRollDetectedCursor) window.showRollDetectedCursor();
            // Find highest checked sanity box value
            let rollValue = 0;
            for (let i = 99; i >= 0; i--) {
                const box = document.getElementById('sanity_' + i);
                if (box && box.checked) {
                    rollValue = i;
                    break;
                }
            }
            if (typeof window.rollDiceOnServer === 'function') {
                window.rollDiceOnServer(`"Sanity"${rollValue}`);
            }
        });

        // Right-click context menu for sanity roll box (7e, 7e-1920, and 7e-modern)
        sanityRollBox.addEventListener('contextmenu', function (e) {
            if (!document.body.classList.contains('system-coc-7e') &&
                !document.body.classList.contains('system-coc-7e-1920') &&
                !document.body.classList.contains('system-coc-7e-modern')) return;
            e.preventDefault();
            e.stopPropagation();
            let rollValue = 0;
            for (let i = 99; i >= 0; i--) {
                const box = document.getElementById('sanity_' + i);
                if (box && box.checked) {
                    rollValue = i;
                    break;
                }
            }
            if (typeof window.showSkillStatContextMenu === 'function') {
                window.showSkillStatContextMenu(e, 'SAN', rollValue, 'stat_SAN', false);
            }
        });
    }

    const sanInput = document.getElementById('san');
    const sanCurrentInput = document.getElementById('sanCurrent');
    const insanityInput = document.getElementById('insanity');

    window.sanityProcessingLock = 0;
    if (!window.sanLossHistory) window.sanLossHistory = [];

    // COOLDOWN TRACKER
    if (typeof window.lastIndefiniteTriggerTime === 'undefined') {
        window.lastIndefiniteTriggerTime = 0;
    }

    let currentSan = parseInt(sanInput?.value) || 0;
    if (typeof window.startSanity === 'undefined' || window.startSanity === 0) {
        window.startSanity = currentSan;
    }
    window.lastSanity = currentSan;

    // Initial Sync (always, even if SAN is 0)
    // Skip for 7e systems - sanity_ checkboxes are independent from SAN field
    // Must check localStorage since body class isn't set yet at script load time
    const selectedSystemCheck = appStorage.getItem('coc_selected_system');
    const is7eCheck = selectedSystemCheck && selectedSystemCheck.startsWith('coc-7e');
    if (!is7eCheck) {
        window.updateSanCheckboxes(currentSan);
    }
    if (sanCurrentInput) sanCurrentInput.value = Math.round(currentSan / 5);
    if (!isSystemNow() && insanityInput) insanityInput.value = Math.max(0, currentSan - 5);

    window.triggerIdeaRoll = function () {
        // User Request: Roll "SAN Idea" with the Idea value
        const ideaInput = document.getElementById('idea');
        const ideaVal = ideaInput ? ideaInput.value : '';

        if (typeof window.rollDiceOnServer === 'function') {
            const expr = `"SAN Idea"${ideaVal}`;
            window.rollDiceOnServer(expr);
        }

        const p = document.getElementById('sanity-alert-window');
        if (p) p.remove();
    };

    // 7e version: Uses INT directly (not INT×5)
    window.triggerIdeaRoll7e = function () {
        const intInput = document.getElementById('int');
        const intVal = intInput ? intInput.value : '';

        if (typeof window.rollDiceOnServer === 'function') {
            const expr = `"SAN Idea"${intVal}`;
            window.rollDiceOnServer(expr);
        }

        const p = document.getElementById('sanity-alert-window');
        if (p) p.remove();
    };

    function syncSanityLogic(e) {
        if (!sanInput) return;

        let sanVal = parseInt(sanInput.value);
        if (isNaN(sanVal)) sanVal = 0;

        if (window.startSanity === 0 && window.lastSanity > 0) window.startSanity = window.lastSanity;
        else if (window.startSanity === 0 && sanVal > 0) {
            window.startSanity = sanVal;
            window.lastSanity = sanVal;
            return;
        }

        window.updateSanCheckboxes(sanVal);
        const fifth = Math.round(sanVal / 5);
        if (sanCurrentInput) sanCurrentInput.value = fifth;
        if (!isSystemNow() && insanityInput) insanityInput.value = Math.max(0, sanVal - 5);

        if (e && e.type !== 'load') {
            const now = Date.now();
            if (now - window.sanityProcessingLock < 1000) return;

            const currentLoss = window.lastSanity - sanVal;
            const historyKey = typeof getSanityHistoryKey === 'function' ? getSanityHistoryKey() : 'coc_sanity_loss_history_default';

            // If SAN INCREASED, reset history and exit (healing/recovery)
            if (sanVal > window.lastSanity) {
                try { appStorage.setItem(historyKey, '[]'); } catch (e) { }
                window.lastSanity = sanVal;
                return;
            }

            // Load per-character history from localStorage
            let sanLossHistory = [];
            try {
                sanLossHistory = JSON.parse(appStorage.getItem(historyKey) || '[]');
            } catch (err) {
                sanLossHistory = [];
            }

            // Add current loss if any
            if (currentLoss > 0) {
                sanLossHistory.push({ amount: currentLoss, timestamp: now });
            }
            // Filter to last hour
            sanLossHistory = sanLossHistory.filter(entry => (now - entry.timestamp) < 3600000);

            // Save back to localStorage
            try { appStorage.setItem(historyKey, JSON.stringify(sanLossHistory)); } catch (e) { }

            const totalLossHour = sanLossHistory.reduce((sum, entry) => sum + entry.amount, 0);
            const sanAtStartOfHour = sanVal + totalLossHour;
            const threshold = Math.round(sanAtStartOfHour * 0.2);
            const charName = (typeof getCharacterNameFromForm === 'function' && getCharacterNameFromForm()) || 'Investigator';

            let indefiniteTriggered = false;

            // CHECK 1: SAN reached 0 = Indefinite Insanity (takes priority)
            if (sanVal === 0 && window.lastSanity > 0) {
                indefiniteTriggered = true;
                window.sanityProcessingLock = now;
                window.lastIndefiniteTriggerTime = now;

                // Reset history
                try { appStorage.setItem(historyKey, '[]'); } catch (e) { }

                const keeperMessage = `☠️ ALERT: ${charName} has reached 0 Sanity Points! Character is INDEFINITELY INSANE.`;
                if (typeof window.sendChatMessageProgrammatic === 'function') {
                    window.sendChatMessageProgrammatic(keeperMessage, 'SL', true).catch(() => {});
                }

                const content = `
                    <div style="color: #D32F2F; font-weight: bold; font-size: 15px;">☠️ <b>Sanity Depleted</b></div>
                    <p style="margin-top:10px;">Your Sanity has reached 0. Your character is <b>indefinitely insane</b>.</p>
                    <p>The Keeper will determine the nature of the insanity and whether the character can continue play.</p>
                    <div style="text-align: center;">
                        <button onclick="document.getElementById('sanity-alert-window').remove()" class="sanity-alert-btn">OK</button>
                    </div>
                 `;
                window.spawnSanityWarning('Indefinite Insanity - Sanity Depleted', content);
            }
            // CHECK 2: 20% Cumulative Loss = Indefinite Insanity
            else if (totalLossHour >= threshold && totalLossHour > 0 && threshold > 0) {
                const inCooldown = (now - window.lastIndefiniteTriggerTime < 3600000);

                if (!inCooldown) {
                    indefiniteTriggered = true;
                    window.sanityProcessingLock = now;
                    window.lastIndefiniteTriggerTime = now;

                    // Reset history
                    try { appStorage.setItem(historyKey, '[]'); } catch (e) { }

                    const keeperMessage = `🚨 ALERT: ${charName} lost ${totalLossHour} SAN in the last hour (>=20% of start-of-hour SAN: ${threshold}). Indefinite Insanity triggered.`;
                    if (typeof window.sendChatMessageProgrammatic === 'function') {
                        window.sendChatMessageProgrammatic(keeperMessage, 'SL', true).catch(() => {});
                    }

                    const msg = "🧠 <b>Indefinite Insanity Warning</b><br><br>You have lost " + totalLossHour + " Sanity points during the last hour of play (≥ 20%).";
                    const content = `
                        <div style="color: #D32F2F; font-weight: bold; font-size: 15px;">${msg}</div>
                        <p style="margin-top:10px;">Your character is indefinitely insane.</p>
                        <div style="text-align: center;">
                            <button onclick="document.getElementById('sanity-alert-window').remove()" class="sanity-alert-btn">OK</button>
                        </div>
                     `;
                    window.spawnSanityWarning('Indefinite Insanity Warning', content);
                }
            }

            // CHECK 3: 5+ Single Loss = Temporary Insanity (only if indefinite didn't trigger AND SAN > 0)
            if (!indefiniteTriggered && currentLoss >= 5 && sanVal > 0) {
                window.sanityProcessingLock = now;

                const keeperMessage = `⚠️ ALERT: ${charName} lost ${currentLoss} SAN in a single event (≥5 points). Temporary insanity check required!`;
                if (typeof window.sendChatMessageProgrammatic === 'function') {
                    window.sendChatMessageProgrammatic(keeperMessage, 'SL', true).catch(() => {});
                }

                const msg = "😱 <b>Temporary Insanity Warning</b><br>You lost " + currentLoss + " Sanity points in a single event (≥ 5).";
                const content = `
                    <div style="color: #D32F2F; font-weight: bold; font-size: 15px;">${msg}</div>
                    <p style="margin-top:10px;">Please roll Idea to check for Temporary Insanity.</p>
                    <div style="display: flex; gap: 10px; margin-top:10px; justify-content: center;">
                        <button onclick="window.triggerIdeaRoll()" class="sanity-alert-btn" style="background:var(--bg-tertiary, #e0e0e0);">🎲 Roll Idea</button>
                        <button onclick="document.getElementById('sanity-alert-window').remove()" class="sanity-alert-btn">Dismiss</button>
                    </div>
                 `;
                window.spawnSanityWarning('Temporary Insanity Warning', content);
            }
        }
        window.lastSanity = sanVal;
    }

    if (sanInput) {
        sanInput.addEventListener('focus', () => {
            const val = parseInt(sanInput.value) || 0;
            if (val > 0) {
                window.lastSanity = val;
                if (window.startSanity === 0) window.startSanity = val;
            }
        });
        sanInput.addEventListener('change', syncSanityLogic);
        sanInput.addEventListener('input', (e) => {
            const val = parseInt(e.target.value) || 0;
            window.updateSanCheckboxes(val);
            if (sanCurrentInput) sanCurrentInput.value = Math.round(val / 5);
            if (!isSystemNow() && insanityInput) insanityInput.value = Math.max(0, val - 5);
        });
        // Double-click to roll SAN (non-7E systems only)
        // In 7E, rolling is done from the sanity checkbox grid, not the text field
        sanInput.addEventListener('dblclick', async function (e) {
            // Skip for 7E systems - use sanity checkbox grid instead
            if (document.body.classList.contains('system-coc-7e') ||
                document.body.classList.contains('system-coc-7e-1920') ||
                document.body.classList.contains('system-coc-7e-modern')) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            if (window.showRollDetectedCursor) window.showRollDetectedCursor();
            // In 4e/other systems, roll the SAN field value
            const rollValue = parseInt(sanInput.value) || 0;
            if (typeof window.rollDiceOnServer === 'function') {
                window.rollDiceOnServer(`"Sanity"${rollValue}`);
            }
        }, true); // Use capture phase to run first
    }

    for (let i = 0; i <= 99; i++) {
        const box = document.getElementById('sanity_' + i);
        if (box) {
            // Double-click on any sanity box to roll current sanity (7e and 7e-modern)
            box.addEventListener('dblclick', function (e) {
                if (!document.body.classList.contains('system-coc-7e') &&
                    !document.body.classList.contains('system-coc-7e-1920') &&
                    !document.body.classList.contains('system-coc-7e-modern')) return;
                e.preventDefault();
                e.stopPropagation();
                if (window.showRollDetectedCursor) window.showRollDetectedCursor();
                // Find highest checked box value
                let rollValue = 0;
                for (let k = 99; k >= 0; k--) {
                    const checkBox = document.getElementById('sanity_' + k);
                    if (checkBox && checkBox.checked) {
                        rollValue = k;
                        break;
                    }
                }
                if (typeof window.rollDiceOnServer === 'function') {
                    window.rollDiceOnServer(`"Sanity"${rollValue}`);
                }
            });
            // Right-click context menu for sanity boxes (7e and 7e-modern)
            box.addEventListener('contextmenu', function (e) {
                if (!document.body.classList.contains('system-coc-7e') &&
                    !document.body.classList.contains('system-coc-7e-1920') &&
                    !document.body.classList.contains('system-coc-7e-modern')) return;
                e.preventDefault();
                e.stopPropagation();
                let rollValue = 0;
                for (let k = 99; k >= 0; k--) {
                    const checkBox = document.getElementById('sanity_' + k);
                    if (checkBox && checkBox.checked) {
                        rollValue = k;
                        break;
                    }
                }
                if (typeof window.showSkillStatContextMenu === 'function') {
                    window.showSkillStatContextMenu(e, 'SAN', rollValue, 'stat_SAN', false);
                }
            });
            box.onclick = function (e) {
                const clickedValue = i;

                // In 7e mode, checkboxes cascade but don't sync to SAN field
                if (document.body.classList.contains('system-coc-7e') ||
                    document.body.classList.contains('system-coc-7e-1920')) {
                    // Check the clicked box's state AFTER browser changed it
                    const clickedBox = document.getElementById('sanity_' + clickedValue);
                    const wasJustUnchecked = clickedBox && !clickedBox.checked;

                    // Check if there are any checked boxes ABOVE the clicked value
                    // This tells us if user clicked in the middle or at the top
                    let hasCheckedAbove = false;
                    for (let k = clickedValue + 1; k <= 99; k++) {
                        const upperBox = document.getElementById('sanity_' + k);
                        if (upperBox && upperBox.checked) {
                            hasCheckedAbove = true;
                            break;
                        }
                    }

                    // Calculate old sanity BEFORE the click changed anything
                    let oldSanityFromGrid = 0;
                    if (wasJustUnchecked) {
                        if (hasCheckedAbove) {
                            // Find the highest checked box (there's a gap at clickedValue)
                            for (let k = 99; k >= 0; k--) {
                                const checkBox = document.getElementById('sanity_' + k);
                                if (checkBox && checkBox.checked) {
                                    oldSanityFromGrid = k;
                                    break;
                                }
                            }
                        } else {
                            // User clicked the highest - old value was clickedValue
                            oldSanityFromGrid = clickedValue;
                        }
                    } else {
                        // User clicked unchecked box - find current highest
                        for (let k = 99; k >= 0; k--) {
                            const checkBox = document.getElementById('sanity_' + k);
                            if (checkBox && checkBox.checked && k !== clickedValue) {
                                oldSanityFromGrid = k;
                                break;
                            }
                        }
                    }

                    // Determine target value based on user intent:
                    let targetValue;
                    if (wasJustUnchecked) {
                        if (hasCheckedAbove) {
                            // User clicked a checked box in the middle - set to that value
                            targetValue = clickedValue;
                        } else {
                            // User clicked the HIGHEST checked box - toggle off (decrement)
                            targetValue = clickedValue > 0 ? clickedValue - 1 : 0;
                        }
                    } else {
                        // User clicked an unchecked box - set to that value
                        targetValue = clickedValue;
                    }

                    // Cascade: check all boxes from 0 to target value
                    // Only the TOP box (targetValue) gets the 'san-top' class for ring display
                    for (let j = 0; j <= 99; j++) {
                        const otherBox = document.getElementById('sanity_' + j);
                        if (otherBox) {
                            otherBox.checked = (j <= targetValue);
                            // Only the top value gets the ring class
                            if (j === targetValue) {
                                otherBox.classList.add('san-top');
                            } else {
                                otherBox.classList.remove('san-top');
                            }
                        }
                    }

                    // 7e Sanity Loss Detection
                    const newSanityFromGrid = targetValue;
                    const sanLoss = oldSanityFromGrid - newSanityFromGrid;

                    // Only evaluate insanity triggers when sanity is reduced (ignore healing/increases)
                    if (sanLoss <= 0) {
                        if (typeof autoSave === 'function') autoSave();
                        return;
                    }

                    // Get reference SAN from input field for 20% calculation
                    const sanField = document.getElementById('san');
                    const referenceSAN = parseInt(sanField?.value) || 0;
                    const twentyPercent = Math.round(referenceSAN * 0.2);
                    // Total loss = difference between SAN field and current sanity grid
                    const totalLossFromReference = referenceSAN - newSanityFromGrid;

                    const charName = (typeof getCharacterNameFromForm === 'function' ? getCharacterNameFromForm() : '') || 'Investigator';

                    // CHECK 1: 20% total loss from reference SAN = Indefinite Insanity
                    // Triggers when sanity grid is 20%+ below the SAN field value
                    if (totalLossFromReference >= twentyPercent && twentyPercent > 0) {
                        const keeperMsg = `🚨 ALERT: ${charName} has lost ${totalLossFromReference} SAN total (≥20% of reference SAN ${referenceSAN}: ${twentyPercent}). Indefinite Insanity triggered.`;
                        if (typeof window.sendChatMessageProgrammatic === 'function') {
                            window.sendChatMessageProgrammatic(keeperMsg, 'SL', true).catch(() => {});
                        }
                        if (typeof window.spawnSanityWarning === 'function') {
                            window.spawnSanityWarning('Indefinite Insanity - 20% Loss', `
                                <div style="color: #D32F2F; font-weight: bold;">🧠 Indefinite Insanity</div>
                                <p>Current Sanity: <b>${newSanityFromGrid}</b> (Reference SAN: ${referenceSAN})</p>
                                <p>Total Loss: <b>${totalLossFromReference}</b> (≥ 20%: ${twentyPercent})</p>
                                <p>The investigator has gone <b>indefinitely insane</b>!</p>
                                <div style="text-align: center; margin-top: 15px;">
                                    <button onclick="document.getElementById('sanity-alert-window').remove()" class="sanity-alert-btn">I understand</button>
                                </div>
                            `);
                        } else {
                            showCustomAlert(`Current Sanity: ${newSanityFromGrid} (Reference SAN: ${referenceSAN})\nTotal Loss: ${totalLossFromReference} (≥ 20%: ${twentyPercent})\n\nThe investigator has gone indefinitely insane!`, {
                                title: 'Indefinite Insanity',
                                type: 'danger',
                                icon: '🧠'
                            });
                        }
                        // Check the Indefinite Insanity checkbox
                        const indefInsaneBox = document.getElementById('check_IndefInsane');
                        if (indefInsaneBox) indefInsaneBox.checked = true;
                    }
                    // CHECK 2: 5+ loss in single event = Temporary Insanity check
                    else if (sanLoss >= 5) {
                        const keeperMsg = `⚠️ ALERT: ${charName} lost ${sanLoss} SAN in a single event (≥5 points). Temporary insanity check required!`;
                        if (typeof window.sendChatMessageProgrammatic === 'function') {
                            window.sendChatMessageProgrammatic(keeperMsg, 'SL', true).catch(() => {});
                        }
                        // 7e uses INT directly for Idea roll (not INT×5)
                        const intValue = parseInt(document.getElementById('int')?.value) || 0;
                        if (typeof window.spawnSanityWarning === 'function') {
                            window.spawnSanityWarning('Temporary Insanity Warning', `
                                    <div style="color: #D32F2F; font-weight: bold;">😱 Temporary Insanity Warning</div>
                                    <p>You lost <b>${sanLoss}</b> Sanity points in a single event (≥5).</p>
                                    <p>Please roll <b>Idea (INT = ${intValue}%)</b> to check for Temporary Insanity.</p>
                                    <div style="display: flex; gap: 10px; margin-top:10px; justify-content: center;">
                                        <button onclick="window.triggerIdeaRoll7e && window.triggerIdeaRoll7e()" class="sanity-alert-btn" style="background:var(--bg-tertiary, #e0e0e0);">🎲 Roll Idea</button>
                                        <button onclick="document.getElementById('sanity-alert-window').remove()" class="sanity-alert-btn">Dismiss</button>
                                    </div>
                                `);
                        } else {
                            showCustomAlert(`You lost ${sanLoss} SAN in a single event (≥5 points).\n\nRoll IDEA (INT = ${intValue}%) to check for temporary insanity.\n• Success = Temporary insanity\n• Failure = Foggy memory of events`, {
                                title: 'Temporary Insanity Warning',
                                type: 'warning',
                                icon: '😱'
                            });
                        }
                        // Check the Temporary Insanity checkbox
                        const tempInsaneBox = document.getElementById('check_TempInsane');
                        if (tempInsaneBox) tempInsaneBox.checked = true;
                    }

                    // CHECK 3: Sanity at 0 = Permanent Insanity
                    if (targetValue === 0) {
                        const charName = (typeof getCharacterNameFromForm === 'function' ? getCharacterNameFromForm() : '') || 'Investigator';
                        const keeperMsg = `💀 CRITICAL: ${charName}'s sanity has reached 0! The investigator is PERMANENTLY INSANE!`;
                        if (typeof window.sendChatMessageProgrammatic === 'function') {
                            window.sendChatMessageProgrammatic(keeperMsg, 'SL', true).catch(() => {});
                        }
                        if (typeof window.spawnSanityWarning === 'function') {
                            window.spawnSanityWarning('Permanent Insanity', `
                                <div style="color: #000; font-weight: bold; font-size: 18px;">💀 PERMANENT INSANITY 💀</div>
                                <p style="margin-top: 10px;">Your sanity has reached <b>0</b>.</p>
                                <p>The investigator is now <b>permanently insane</b> and becomes an NPC under the Keeper's control.</p>
                                <p style="color: #D32F2F; font-weight: bold;">This character can no longer be played.</p>
                                <div style="text-align: center; margin-top: 15px;">
                                    <button onclick="document.getElementById('sanity-alert-window').remove()" class="sanity-alert-btn" style="background: #000; color: #fff;">I understand</button>
                                </div>
                            `);
                        } else {
                            showCustomAlert('Your sanity has reached 0.\n\nThe investigator is now permanently insane and becomes an NPC under the Keeper\'s control.\n\nThis character can no longer be played.', {
                                title: 'Permanent Insanity',
                                type: 'danger',
                                icon: '💀'
                            });
                        }
                    }

                    // Don't sync to SAN field - just save
                    if (typeof autoSave === 'function') autoSave();
                    return;
                }
                if (sanInput) {
                    // Calculate max sanity based on 99 - Cthulhu Mythos
                    const cm = parseInt(document.getElementById('skill_cthulhuMythos')?.value) || 0;
                    const maxSan = 99 - cm;

                    // Validate: prevent selecting values above maximum
                    if (clickedValue > maxSan) {
                        // Uncheck the illegally high checkbox and return
                        const clickedBox = document.getElementById('sanity_' + clickedValue);
                        if (clickedBox) clickedBox.checked = false;
                        return;
                    }

                    const current = parseInt(sanInput.value) || 0;
                    if (window.startSanity === 0) window.startSanity = current;
                    window.lastSanity = current;

                    // Toggle behavior: if clicking the same value, decrement by 1
                    if (current === clickedValue) {
                        sanInput.value = Math.max(0, clickedValue - 1);
                    } else {
                        sanInput.value = clickedValue;
                    }
                    syncSanityLogic({ type: 'click' });
                }
            };
        }
    }
};

if (document.readyState === 'complete') window.setup4eLogicFinal();
else window.addEventListener('load', window.setup4eLogicFinal);


// ===



// ================


// ================


// ================


// ================


// ================


// ================


// ================


// ================


// ================


// ================


// ================


// ================


// ================


// ================


// ================


// ================



// ================================================================
// V66 PINGER DOCTOR: "The Beacon"
// ================================================================
(function () {
    const waiter = setInterval(() => {
        if (typeof window.rollDiceOnServer === 'function' && performance.now() > 4500) {
            clearInterval(waiter);

            // Core PWA no longer sends ONLINE rolls by default.
            // Only ensure polling starts for named player sessions.
            const isKeeper = typeof window.isKeeperMode === 'function' && window.isKeeperMode();
            if (!isKeeper) {
                // For players: only connect if they have a committed session name
                const committedName = (typeof window.getCommittedPlayerName === 'function')
                    ? window.getCommittedPlayerName()
                    : '';
                if (committedName && committedName.length > 0) {
                    if (window.networkManager && typeof window.networkManager.startPolling === 'function') {
                        window.networkManager.startPolling();
                    }
                }
            }
        }
    }, 500);
})();


// ================================================================
// V74 DOCTOR: "The ID Fixer"
// ================================================================
(function () {
    // 1. SAFE HELPER: Get Player Name
    window.getPlayerNameSafe = function () {
        if (typeof window.getPlayerName === 'function') return window.getPlayerName();
        const input = document.getElementById('characterName');
        if (input && input.value) return input.value;
        return 'Investigator';
    };

    // 2. DISPLAY ROLL - REMOVED: was overriding player-rolls.js version which has avatar support
    // The real displayPlayerRoll is in player-rolls.js (exposed via window.displayPlayerRoll)

    // 3. CHECK NEW ITEMS (The Popup Trigger)
    window.checkAndShowNewItems = function () {
        if (typeof window.lastDiceRollCount === 'undefined') window.lastDiceRollCount = window.diceRollHistory ? window.diceRollHistory.length : 0;
        if (typeof window.lastChatMessageCount === 'undefined') window.lastChatMessageCount = window.chatMessageHistory ? window.chatMessageHistory.length : 0;

        if (window.diceRollHistory && window.diceRollHistory.length > window.lastDiceRollCount) {
            const newRolls = window.diceRollHistory.slice(window.lastDiceRollCount);
            newRolls.forEach(roll => {
                // Skip old rolls (older than 2 minutes) to prevent flood on reload
                if (roll.timestamp) {
                    const rollTime = roll.timestamp instanceof Date ? roll.timestamp.getTime() : new Date(roll.timestamp).getTime();
                    const rollAge = Date.now() - rollTime;
                    if (rollAge > 120000) return; // 2 minutes
                }

                const isOnlinePing = roll.skillName === 'ONLINE' || (roll.expression && roll.expression.includes('ONLINE'));
                const amKeeper = typeof window.isKeeperMode === 'function' ? window.isKeeperMode() : false;

                if (!isOnlinePing || amKeeper) {
                    if (typeof showDiceRollPopup === 'function') {
                        showDiceRollPopup(roll);
                    }
                }
            });
            window.lastDiceRollCount = window.diceRollHistory.length;
        }

        if (window.chatMessageHistory && window.chatMessageHistory.length > window.lastChatMessageCount) {
            const newMessages = window.chatMessageHistory.slice(window.lastChatMessageCount);
            const keeperMode = typeof window.isKeeperMode === 'function' && window.isKeeperMode();
            const playerName = typeof window.getPlayerName === 'function' ? window.getPlayerName() : 'Player';

            newMessages.forEach(msg => {
                // NOTE: Age check removed - server timestamps may have timezone issues
                // The slice from lastChatMessageCount already ensures we only process new messages

                const msgToUpper = msg.to ? msg.to.toUpperCase() : '';
                const isKeeperIdentity = typeof window.isKeeperChatIdentity === 'function'
                    ? window.isKeeperChatIdentity
                    : (name) => {
                        const upper = (name || '').toString().trim().toUpperCase();
                        return upper === 'SL' || upper === 'KEEPER';
                    };
                const chatLogin = String(window.loginManager?.getUsername?.() || '').toUpperCase();
                const isForThisPlayer = msgToUpper === playerName.toUpperCase() || (!!chatLogin && msgToUpper === chatLogin);
                const isForKeeperTarget = isKeeperIdentity(msg.to);
                const isBroadcast = msgToUpper === 'ALL';
                const isSentByMe = msg.isLocalChat || (msg.senderLogin && chatLogin
                    ? msg.senderLogin.toUpperCase() === chatLogin
                    : keeperMode ? isKeeperIdentity(msg.from) : (msg.from === playerName));
                const isInitiativeRequest = msg.message && msg.message.includes('INITIATIVE REQUEST');

                // Show messages for this player or broadcast messages, but not messages sent by yourself
                // Exception: Keeper sees all messages EXCEPT their own initiative requests
                const shouldShow = !isSentByMe && (isForThisPlayer || isForKeeperTarget || isBroadcast || (keeperMode && !isInitiativeRequest));

                if (shouldShow && typeof window.showChatMessagePopup === 'function') {
                    window.showChatMessagePopup(msg);
                }
            });

            if (typeof refreshChatDisplay === 'function') refreshChatDisplay();
            window.lastChatMessageCount = window.chatMessageHistory.length;
        }
    };

    // 4. NETWORK INIT
    if (window.networkManager && typeof window.networkManager.init === 'function') {
        window.networkManager.init({
            getPlayerName: window.getPlayerNameSafe,
            getCommittedPlayerName: () => (typeof window.getCommittedPlayerName === 'function' ? window.getCommittedPlayerName() : ''),
            // Use the same getDiceSystem as dice-roller.js (General system on wire).
            getDiceSystem: () => typeof window.getDiceSystem === 'function' ? window.getDiceSystem() : 'general',
            getBrowserTag: () => typeof window.getBrowserTag === 'function' ? window.getBrowserTag() : 'unknown',
            onMessage: (text) => {
                if (typeof window.processServerResponse === 'function') window.processServerResponse(text);
            }
        });
    }

    // 5. START LOOP (Poll + Check)
    window.startNetworkServices = function () {
        if (window.networkInterval) clearInterval(window.networkInterval);
        if (window.networkManager && typeof window.networkManager.startPolling === 'function') {
            window.networkManager.startPolling();
        }
        window.networkInterval = setInterval(() => checkAndShowNewItems(), 500);
    };

    window.startNetworkServices();

})();

// ================================================================
// V75 TEMPORARY INSANITY LOGIC (REVISED: CUSTOM DIALOGS)
// ================================================================
// 1. Inject Custom Dialog System (if missing)
// 2. Enable 5+ SAN Loss Check -> Manual Trigger Dialog
// 3. Intercept Result -> Custom Outcome Dialog
// 4. Notify Keeper
// ================================================================

(function () {
    // ================================================================
    // 0. HELPER: Ensure Dialog System Exists
    // Adapted from setup4eLogicFinal to ensure availability in 7e
    // ================================================================
    function ensureSanityDialogSystem() {
        // 1. CSS
        const styleId = 'coc-sanity-alert-style-v75';
        if (!document.getElementById(styleId)) {
            const style = document.createElement('style');
            style.id = styleId;
            style.textContent = `
                .sanity-alert-panel {
                    position: fixed;
                    width: 400px;
                    background: var(--panel-bg, #ffffff);
                    color: var(--text-primary, #333);
                    border-radius: 10px;
                    box-shadow: 0 4px 20px rgba(0,0,0,0.4);
                    z-index: 10000;
                    overflow: hidden;
                    font-family: inherit;
                    border: 1px solid var(--border-color, #ccc);
                    top: 100px;
                    left: 50%;
                    transform: translateX(-50%);
                }
                .sanity-alert-header {
                    background: #FFD700;
                    color: #333; 
                    padding: 12px 15px;
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    cursor: move;
                    font-weight: bold;
                    font-size: 16px;
                    border-bottom: 1px solid rgba(0,0,0,0.1);
                }
                .sanity-alert-header button {
                    background: none;
                    border: none;
                    font-size: 24px; 
                    cursor: pointer;
                    color: #333;
                    line-height: 1;
                    padding: 0 5px;
                }
                .sanity-alert-content {
                    padding: 20px;
                    color: var(--text-primary, #333);
                    font-size: 14px;
                    line-height: 1.5;
                }
                .sanity-alert-btn {
                    padding: 8px 20px;
                    background: var(--bg-secondary, #fff);
                    color: var(--text-primary, #333);
                    border: 1px solid var(--border-color, #ccc);
                    border-radius: 4px;
                    cursor: pointer;
                    font-weight: bold;
                    margin-top: 5px;
                }
                .sanity-alert-btn:hover { 
                    background: var(--bg-tertiary, #f0f0f0); 
                }
                .sanity-alert-btn.primary {
                    background: #FFD700; /* Gold */
                    color: black;
                    border: none;
                }
                .sanity-alert-btn.primary:hover {
                    background: #FFC107;
                }
            `;
            document.head.appendChild(style);
        }

        // 2. JS: Global Spawn Function
        if (typeof window.spawnSanityWarning !== 'function') {
            window.spawnSanityWarning = function (title, htmlContent) {
                // Remove existing if any
                const existing = document.getElementById('sanity-alert-window');
                if (existing) existing.remove();

                const panel = document.createElement('div');
                panel.id = 'sanity-alert-window';
                panel.className = 'sanity-alert-panel';
                // Positioning handled by CSS (center) or JS drag

                panel.innerHTML = `
                    <div class="sanity-alert-header" id="sanity-alert-header">
                        <span>${title}</span>
                        <button onclick="document.getElementById('sanity-alert-window').remove()">&times;</button>
                    </div>
                    <div class="sanity-alert-content">
                        ${htmlContent}
                    </div>
                `;
                document.body.appendChild(panel);

                // Make Draggable
                const header = panel.querySelector('#sanity-alert-header');
                let isDragging = false;
                let startX, startY;
                let initialLeft, initialTop;

                // Fix initial inline styles for dragging calculation
                const rect = panel.getBoundingClientRect();
                panel.style.left = rect.left + 'px';
                panel.style.top = rect.top + 'px';
                panel.style.transform = 'none'; // Clear center transform once positioned

                header.addEventListener('mousedown', (e) => {
                    isDragging = true;
                    startX = e.clientX;
                    startY = e.clientY;
                    initialLeft = panel.offsetLeft;
                    initialTop = panel.offsetTop;
                    header.style.cursor = 'grabbing';
                    document.addEventListener('mousemove', onMouseMove);
                    document.addEventListener('mouseup', onMouseUp);
                });

                function onMouseMove(e) {
                    if (!isDragging) return;
                    const dx = e.clientX - startX;
                    const dy = e.clientY - startY;
                    panel.style.left = (initialLeft + dx) + 'px';
                    panel.style.top = (initialTop + dy) + 'px';
                }

                function onMouseUp() {
                    isDragging = false;
                    header.style.cursor = 'move';
                    document.removeEventListener('mousemove', onMouseMove);
                    document.removeEventListener('mouseup', onMouseUp);
                }
            };
        }
    }

    ensureSanityDialogSystem();




    // ================================================================
    // 2. OVERRIDE handleSANLoss
    // ================================================================

    window.handleSANLoss = async function (option, rollData) {
        let sanLoss = 0;

        if (option === '0') {
            sanLoss = 0;
        } else if (option === '1') {
            sanLoss = 1;
        } else {
            const characterName = getCharacterNameFromForm();
            const safeName = characterName.replace(/"/g, "'");
            const expression = `"${safeName} SAN Loss"${option}`;

            try {
                const rollResult = await rollDiceAndWaitForResult(expression);
                sanLoss = parseInt(rollResult) || 0;
            } catch (error) {
                showCustomAlert('Error rolling SAN loss dice. Please try again.', {
                    title: 'Dice Roll Error',
                    type: 'danger',
                    icon: '❌'
                });
                return;
            }
        }

        // Apply SAN loss
        const sanField = document.getElementById('san');
        if (sanField) {
            const currentSAN = parseInt(sanField.value) || 0;
            const newSAN = Math.max(0, currentSAN - sanLoss);
            sanField.value = newSAN;

            if (typeof updateSanCheckboxes === 'function') updateSanCheckboxes(newSAN);
            autoSave();

            const message = sanLoss === 0
                ? '🧠 No SAN loss'
                : `💀 Lost ${sanLoss} SAN\n\n${currentSAN} → ${newSAN}`;

            showExperienceNotification(message, sanLoss === 0 ? '#4CAF50' : '#f44336');

            // Track SAN loss history
            if (!window.sanLossHistory) window.sanLossHistory = [];
            const now = Date.now();
            // Store SAN *before* this loss
            window.sanLossHistory.push({ amount: sanLoss, timestamp: now, sanAtTime: currentSAN });
            // Filter: Keep last 1 hour
            window.sanLossHistory = window.sanLossHistory.filter(entry => (now - entry.timestamp) < 3600000);

            // === INDEFINITE INSANITY CHECK (20% loss in 1 hour) ===
            const totalSanLostInHour = window.sanLossHistory.reduce((sum, entry) => sum + entry.amount, 0);

            // Start SAN is the SAN before the oldest recorded loss in the window
            const startSan = window.sanLossHistory.length > 0 ? window.sanLossHistory[0].sanAtTime : currentSAN;

            let indefiniteTriggered = false;

            if (startSan > 0 && totalSanLostInHour > 0) {
                const percentLost = totalSanLostInHour / startSan;

                if (percentLost >= 0.2) {
                    indefiniteTriggered = true;
                    const charName = getCharacterNameFromForm() || 'Investigator';
                    const twentyPercent = Math.round(startSan * 0.2);

                    // Send notification to Keeper
                    const keeperMessage = `🚨 ALERT: ${charName} has triggered INDEFINITE INSANITY (Cumulative)! Lost ${totalSanLostInHour} SAN in last hour (≥20% of Start SAN: ${twentyPercent}).`;
                    if (typeof window.sendChatMessageProgrammatic === 'function') {
                        window.sendChatMessageProgrammatic(keeperMessage, 'SL', true).catch(() => {});
                    }

                    // 2. Show Dialog to Player - Delated for UX
                    setTimeout(() => {
                        const content = `
                            <div style="color: #D32F2F; font-weight: bold; font-size: 16px; margin-bottom: 10px;">
                                🚨 INDEFINITE INSANITY
                            </div>
                            <p>Total Sanity Lost (Last Hour): <b>${totalSanLostInHour}</b></p>
                            <p>(≥ 20% of Start Sanity: ${twentyPercent})</p>
                            <hr style="opacity: 0.2; margin: 10px 0;">
                            <p>The investigator has gone <b>indefinitely insane</b> due to cumulative trauma!</p>
                            <p><i>The Keeper will work with you to determine the nature of the insanity, duration, and effects.</i></p>
                            <div style="text-align: center; margin-top: 15px;">
                                <button onclick="document.getElementById('sanity-alert-window').remove()" class="sanity-alert-btn">I understand</button>
                            </div>
                        `;
                        window.spawnSanityWarning('Indefinite Insanity Triggered', content);
                    }, 500);
                }
            }

            // === TEMPORARY INSANITY CHECK (5+ SAN lost in one go) ===
            // Trigger if 5+ SAN lost in one go -> MANUAL TRIGGER DIALOG
            // ONLY IF INDEFINITE DID NOT TRIGGER (Indefinite is worse/precedes)
            if (sanLoss >= 5 && !indefiniteTriggered) {
                setTimeout(async () => {
                    const intValue = parseInt(document.getElementById('int')?.value) || 0;
                    const ideaValue = intValue * 5; // Idea Roll is INT * 5

                    // helper to trigger roll via button
                    window.triggerTempInsanityRoll = function () {
                        // User Request: Read directly from idea input box
                        const ideaInput = document.getElementById('idea');
                        const ideaVal = ideaInput ? ideaInput.value : (intValue * 5);

                        // User Request: Roll "SAN Idea" instead of just "Idea"
                        // FIX: Use "TempInsanityCheck" as a wire-token to avoid server mangling
                        const expr = `"TempInsanityCheck"${ideaVal}`;

                        if (typeof rollDiceOnServer === 'function') rollDiceOnServer(expr);

                        // Close dialog
                        const p = document.getElementById('sanity-alert-window');
                        if (p) p.remove();
                    };

                    const content = `
                        <div style="color: #D32F2F; font-weight: bold; font-size: 15px; margin-bottom: 10px;">
                            😱 SAN Idea Check (Temp. Insanity)
                        </div>
                        <p>You lost <b>${sanLoss} Sanity</b> points in a single event (≥ 5).</p>
                        <p>You must roll <b>SAN Idea</b> to check for Temporary Insanity.</p>
                        <ul>
                            <li><b>Success</b> = Temporary Insanity</li>
                            <li><b>Failure</b> = Safe (Memories Repressed)</li>
                        </ul>
                        <div style="display: flex; gap: 10px; margin-top:15px; justify-content: center;">
                            <button onclick="window.triggerTempInsanityRoll()" class="sanity-alert-btn primary">🎲 Roll SAN Idea (${ideaValue}%)</button>
                            <button onclick="document.getElementById('sanity-alert-window').remove()" class="sanity-alert-btn">Dismiss</button>
                        </div>
                    `;

                    window.spawnSanityWarning('SAN Idea Check', content);

                }, 500);
            }
        }
    };

    // ================================================================
    // 3. OVERRIDE showDiceRollPopup (Outcomes)
    // ================================================================

    const originalShowDiceRollPopup = window.showDiceRollPopup;

    window.showDiceRollPopup = function (rollData) {
        // HOSTILE INTERCEPTION for Temporary Insanity
        // Check Name OR Expression (detect "SAN Idea", "SAN_Idea", or "Temporary Insanity")
        const expr = (rollData.parsed && rollData.parsed.expression) ? rollData.parsed.expression : '';
        const isSanIdea = rollData.skillName.includes('SAN Idea') ||
            rollData.skillName.includes('SAN_Idea') ||
            rollData.skillName.includes('Temporary Insanity') ||
            rollData.skillName.includes('TempInsanityCheck') ||
            expr.includes('SAN Idea') ||
            expr.includes('SAN_Idea') ||
            expr.includes('TempInsanityCheck');

        if (rollData.skillName && isSanIdea) {

            // Force Rename for Standard Popup consistency
            // This ensures "TempInsanityCheck" becomes "SAN Idea" in the popup title
            rollData.skillName = "SAN Idea";

            // Re-implement basic success check (Idea Roll = <= Target)
            let target = 0;
            if (expr) {
                const match = expr.match(/(Temporary Insanity|SAN Idea|SAN_Idea|TempInsanityCheck)"\s*(\d+)/i);
                if (match) target = parseInt(match[match.length - 1]); // Last capture group is digits
            }

            let isSuccess = false;
            let currentRoll = 0;
            const resultText = rollData.result;
            if (isRollTechnicalError(resultText)) {
                // Technical error from server - not a success/failure, and should not trigger SAN-idea logic
                if (typeof originalShowDiceRollPopup === 'function') {
                    originalShowDiceRollPopup(rollData);
                }
                return;
            }

            // Check standard failure conditions from formatDiceResult logic
            const resultNumber = parseFloat(resultText);
            const isNegative = !isNaN(resultNumber) && resultNumber < 0;
            const hasFailKeyword = resultText.toLowerCase().includes('fail') ||
                resultText.toLowerCase().includes('miss') ||
                resultText.toLowerCase().includes('fummel') ||
                resultText.toLowerCase().includes('uansett');

            if (isNegative || hasFailKeyword) {
                isSuccess = false;
                currentRoll = resultNumber; // Keep the number for display
            } else if (!isNaN(resultNumber)) {
                // Positive number - check against target
                currentRoll = resultNumber;
                // Standard CoC 7e: Fumble is 96+ (if <50 skill) or 100/99? 
                // Server usually handles this and returns negative/text for fumbles.
                // We will rely on target comparison for simple success.
                isSuccess = currentRoll <= target;

                // Extra safety: 99 and 100 are always fails/fumbles in CoC
                if (currentRoll >= 99) isSuccess = false;
            } else {
                // Fallback text check
                isSuccess = !hasFailKeyword;
            }

            // === SHOW RESULT DIALOG (Non-Blocking) ===
            setTimeout(() => {
                if (isSuccess) {
                    // SUCCESS = BAD
                    const content = `
                        <div style="color: #D32F2F; font-weight: bold; font-size: 16px; margin-bottom: 10px;">
                            🤪 TEMPORARY INSANITY!
                        </div>
                        <p><b>Rolled:</b> ${currentRoll} (Target: ${target}) - SUCCESS</p>
                        <hr style="opacity: 0.2; margin: 10px 0;">
                        <p>The horror is too much to bear.</p>
                        <p>You suffer a bout of <b>Temporary Insanity</b>.</p>
                        <p><i>The Keeper will inform you of the details.</i></p>
                        <div style="text-align: center; margin-top: 15px;">
                            <button onclick="document.getElementById('sanity-alert-window').remove()" class="sanity-alert-btn">I understand</button>
                        </div>
                    `;
                    window.spawnSanityWarning('Result: Temporary Insanity', content);

                    window.sendChatMessageProgrammatic(`WARNING: ${rollData.playerName} FAILED Sanity Check (Success SAN Idea Roll) -> TEMPORARY INSANITY TRIGGERED!`, 'SL', true).catch(() => {});

                } else {
                    // FAILURE = GOOD
                    const content = `
                        <div style="color: #4CAF50; font-weight: bold; font-size: 16px; margin-bottom: 10px;">
                            😰 SAFE... FOR NOW.
                        </div>
                        <p><b>Rolled:</b> ${currentRoll} (Target: ${target}) - FAILURE</p>
                        <hr style="opacity: 0.2; margin: 10px 0;">
                        <p>Your mind protects itself by repressing the details.</p>
                        <p>You are shaken, but <b>not insane</b>.</p>
                        <p><i>You have only vague, foggy memories of the event.</i></p>
                        <div style="text-align: center; margin-top: 15px;">
                            <button onclick="document.getElementById('sanity-alert-window').remove()" class="sanity-alert-btn">Close</button>
                        </div>
                    `;
                    window.spawnSanityWarning('Result: Safe', content);

                    window.sendChatMessageProgrammatic(`INFO: ${rollData.playerName} avoided Temporary Insanity (Failed SAN Idea Roll). Memories repressed.`, 'SL', true).catch(() => {});
                }
            }, 200);
        } else {
            // Also let standard popup show for log/visual confirmation
            if (originalShowDiceRollPopup) {
                originalShowDiceRollPopup(rollData);
            }
        }
    };

    // -------------------------------------------------------------------------
    // SYSTEM LAYOUT OBSERVER
    // Monitors changes to body classes to enforce HP Grid layouts and other
    // system-specific visual adjustments that might be missed by simple clicks.
    // -------------------------------------------------------------------------
    const systemLayoutObserver = new MutationObserver((mutations) => {
        mutations.forEach((mutation) => {
            if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
                const isNow = document.body.classList.contains('system-cthulhu-now');

                // Re-apply HP grid layout
                if (typeof applyHpGridLayoutForSystem === 'function') {
                    applyHpGridLayoutForSystem(isNow);
                }
            }
        });
    });

    // Start observing
    if (document.body) {
        systemLayoutObserver.observe(document.body, { attributes: true });

        // Initial run to clear any startup state
        const isNowInitial = document.body.classList.contains('system-cthulhu-now');
        if (typeof applyHpGridLayoutForSystem === 'function') {
            applyHpGridLayoutForSystem(isNowInitial);
        }
    }

})();


    // Expose functions to window


})();
