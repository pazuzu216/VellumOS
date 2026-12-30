(function (global) {
    'use strict';

    const modules = global.VellumWindowModules = global.VellumWindowModules || {};
    let installedApi = null;

    modules.windowPopout = Object.freeze({
        install: function (context) {
            if (installedApi) return installedApi;
            context = context || {};
            const appStorage = context.appStorage;

            // === POP-OUT WINDOW FUNCTIONALITY ===
            const poppedOutWindows = {}; // Track popped out windows by panel ID
            const POPOUT_STATE_KEY = 'coc_popout_states';

            // Expose function to get pop-out window for a panel (for real-time updates)
            window.getPopoutWindow = function (panelId) {
                const win = poppedOutWindows[panelId];
                if (win && !win.closed) {
                    return win;
                }
                return null;
            };

            // Check if a panel is popped out
            window.isPanelPoppedOut = function (panelId) {
                return window.getPopoutWindow(panelId) !== null;
            };

            // Get panel title from header
            function getPanelTitle(panel) {
                const header = panel.querySelector('h2, h3, .keeper-panel-header span');
                if (header) {
                    return header.textContent.trim();
                }
                return panel.id || 'Panel';
            }

            // Pop out a panel into its own browser window
            window.popOutPanel = function (panelId) {
                const panel = document.getElementById(panelId);
                if (!panel) return;

                // Check if already popped out
                if (poppedOutWindows[panelId] && !poppedOutWindows[panelId].closed) {
                    poppedOutWindows[panelId].focus();
                    return;
                }

                // Get panel dimensions
                const rect = panel.getBoundingClientRect();
                let width = Math.max(rect.width, 400);
                let height = Math.max(rect.height, 300);

                // For sheets, enforce aspect ratio on initial window size
                const isSheet = panelId.startsWith('sheetContainer');
                const isMonster = panelId === 'sheetContainerMonster';
                const sheetAspectRatio = isMonster ? (3840 / 2403) : (756 / 1080);

                if (isSheet) {
                    // Use a reasonable starting size that fits the screen
                    const maxWidth = window.screen.availWidth * 0.8;
                    const maxHeight = window.screen.availHeight * 0.8;

                    // Calculate dimensions that fit within screen while maintaining aspect ratio
                    if (maxWidth / maxHeight > sheetAspectRatio) {
                        // Screen is wider - constrain by height
                        height = maxHeight;
                        width = height * sheetAspectRatio;
                    } else {
                        // Screen is taller - constrain by width
                        width = maxWidth;
                        height = width / sheetAspectRatio;
                    }
                }

                // Get panel title
                const title = getPanelTitle(panel);

                // Open new window with minimal browser chrome
                const popoutWindow = window.open(
                    '',
                    `popout_${panelId}`,
                    `width=${Math.round(width)},height=${Math.round(height)},left=${window.screenX + 50},top=${window.screenY + 50},resizable=yes,scrollbars=yes,location=no,menubar=no,toolbar=no,status=no`
                );

                if (!popoutWindow) {
                    alert('Pop-out blocked! Please allow pop-ups for this site.');
                    return;
                }

                // Store reference
                poppedOutWindows[panelId] = popoutWindow;

                // Build the pop-out window content using DOM manipulation (cleaner than document.write)
                const doc = popoutWindow.document;

                // Set the document title immediately
                doc.title = `${title} - VellumOS`;

                // Link to actual stylesheets instead of extracting CSS
                const baseUrl = window.location.origin + window.location.pathname.replace(/[^/]*$/, '');

                // Add main stylesheet
                const mainStylesheet = document.querySelector('link[href*="styles.css"]');
                const mainStyleLink = doc.createElement('link');
                mainStyleLink.rel = 'stylesheet';
                // Prefer the exact href from the main window (keeps cache-busting query params); fallback to correct path
                mainStyleLink.href = mainStylesheet ? mainStylesheet.href : (baseUrl + 'css/styles.css');
                doc.head.appendChild(mainStyleLink);

                // Add ruleset-specific stylesheet based on body class
                // NOTE: For Cthulhu Now sheets, we skip the ruleset CSS because it has debug styles
                // that break the sanity grid appearance. The base styles.css handles it correctly.
                const bodyClasses = document.body.className;
                let rulesetCss = null;
                const isCthulhuNow = bodyClasses.includes('system-cthulhu-now');

                if (isCthulhuNow && isSheet) {
                    // Skip cthulhu-now.css for sheet pop-outs - it has debug styling that breaks sanity grid
                    rulesetCss = null;
                } else if (isCthulhuNow) {
                    rulesetCss = 'css/cthulhu-now.css';
                } else if (bodyClasses.includes('system-coc-7e')) {
                    rulesetCss = 'css/coc-7e.css';
                } else if (bodyClasses.includes('system-coc-4e')) {
                    rulesetCss = 'css/coc-4e.css';
                }

                if (rulesetCss) {
                    const rulesetStyleLink = doc.createElement('link');
                    rulesetStyleLink.rel = 'stylesheet';
                    rulesetStyleLink.href = baseUrl + rulesetCss;
                    doc.head.appendChild(rulesetStyleLink);
                }

                // Add popout-specific overrides
                const style = doc.createElement('style');

                // Common context menu styles for pop-outs
                const contextMenuStyles = `
                        .popout-context-menu {
                            position: fixed;
                            background: #2d2d2d;
                            color: #e0e0e0;
                            border: 1px solid #555;
                            border-radius: 4px;
                            box-shadow: 2px 2px 8px rgba(0,0,0,0.4);
                            z-index: 10000;
                            min-width: 150px;
                            font-size: 14px;
                        }
                        .popout-context-menu-item {
                            padding: 8px 12px;
                            cursor: pointer;
                            color: #e0e0e0;
                        }
                        .popout-context-menu-item:hover {
                            background: #444;
                        }
                        .popout-context-menu-item.border-bottom {
                            border-bottom: 1px solid #444;
                        }
                    `;

                if (isSheet) {
                    style.textContent = `
                            html, body {
                                height: 100%;
                                width: 100%;
                                margin: 0 !important;
                                padding: 0 !important;
                                overflow: hidden;
                                background: #1a1a1a;
                            }
                            body {
                                display: flex;
                                justify-content: center;
                                align-items: flex-start;
                            }
                            #popoutContent {
                                position: relative;
                                overflow: hidden;
                            }
                            /* Hide elements not needed in popout */
                            .sheet-header, .panel-controls, .btn-minimize, .btn-maximize, .btn-close, .btn-popout,
                            .weapon-clear-btn {
                                display: none !important;
                            }

                            /* Cthulhu Now pop-out fixes */
                            body.system-cthulhu-now #coc7e-luck-grid {
                                display: none !important;
                            }
                            /* Remove debug styling from sanityGrid */
                            body.system-cthulhu-now #sanityGrid {
                                border: none !important;
                                background: transparent !important;
                            }
                            /* Override cthulhu-now.css - restore transparent checkboxes with red circles */
                            body.system-cthulhu-now #sanityGrid input[type="checkbox"],
                            body.system-cthulhu-now input[id^="san_"] {
                                appearance: none !important;
                                -webkit-appearance: none !important;
                                -moz-appearance: none !important;
                                background: transparent !important;
                                border: none !important;
                                outline: none !important;
                                box-shadow: none !important;
                                position: relative !important;
                                width: 16px !important;
                                height: 16px !important;
                                cursor: pointer !important;
                                margin: 0 !important;
                                padding: 0 !important;
                                opacity: 0 !important;
                            }
                            body.system-cthulhu-now #sanityGrid input[type="checkbox"]:checked,
                            body.system-cthulhu-now input[id^="san_"]:checked {
                                opacity: 1 !important;
                            }
                            body.system-cthulhu-now #sanityGrid input[type="checkbox"]:hover,
                            body.system-cthulhu-now input[id^="san_"]:hover {
                                opacity: 0.3 !important;
                            }
                            body.system-cthulhu-now #sanityGrid input[type="checkbox"]:checked::after,
                            body.system-cthulhu-now input[id^="san_"]:checked::after {
                                content: '' !important;
                                position: absolute !important;
                                left: 50% !important;
                                top: 50% !important;
                                width: 18px !important;
                                height: 17px !important;
                                transform: translate(-50%, -50%) rotate(-3deg) !important;
                                border: 2.5px solid #a01515 !important;
                                border-radius: 42% 58% 45% 55% / 52% 48% 58% 42% !important;
                                background: transparent !important;
                                box-shadow: inset 0.5px 0.5px 0 0 rgba(160, 21, 21, 0.3),
                                    0.8px 0.3px 0 0 rgba(139, 0, 0, 0.5),
                                    -0.4px 0.6px 0 0 rgba(178, 34, 34, 0.4),
                                    0.2px -0.5px 0 0 rgba(160, 21, 21, 0.3) !important;
                            }
                            ${contextMenuStyles}
                        `;
                } else {
                    style.textContent = `
                            html, body {
                                height: 100%;
                                width: 100%;
                                margin: 0 !important;
                                padding: 0 !important;
                                overflow: hidden;
                                background: #1a1a1a;
                            }
                            #popoutContent {
                                position: absolute;
                                top: 0;
                                left: 0;
                                right: 0;
                                bottom: 0;
                                width: 100%;
                                height: 100%;
                                overflow: auto;
                            }
                            #popoutContent > * {
                                width: 100% !important;
                                max-width: 100% !important;
                                height: 100% !important;
                                margin: 0 !important;
                            }
                            ${contextMenuStyles}
                        `;
                }
                doc.head.appendChild(style);

                // Clear body and build content - no header, just content
                doc.body.innerHTML = '';

                // Copy body classes to popout for ruleset-specific styling
                doc.body.className = document.body.className;

                const content = doc.createElement('div');
                content.id = 'popoutContent';

                if (isSheet) {
                    // For sheets, use minimal styling to not interfere with field positions
                    doc.body.style.cssText = 'margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #1a1a1a; display: flex; justify-content: center; align-items: flex-start;';
                    content.style.cssText = 'position: relative; overflow: hidden;';
                } else {
                    doc.body.style.cssText = 'margin: 0 !important; padding: 0 !important; width: 100%; height: 100%; overflow: hidden;';
                    content.style.cssText = 'position: absolute; top: 0; left: 0; right: 0; bottom: 0; width: 100%; height: 100%; overflow: auto; margin: 0; padding: 0;';
                }

                doc.body.appendChild(content);

                // Handle window close
                popoutWindow.addEventListener('beforeunload', function () {
                    if (window.opener && window.opener.dockPanel) {
                        window.opener.dockPanel(panelId);
                    }
                });

                // Clone panel content to popout window
                const contentContainer = panel.querySelector('.chat-content, .keeper-panel-content, .calculator-content, .raw-command-content, .player-handouts-content, .handouts-content, .keeper-rolls-list, .sheet-content-wrapper');
                if (contentContainer) {
                    const clone = contentContainer.cloneNode(true);
                    const popoutContent = popoutWindow.document.getElementById('popoutContent');
                    popoutContent.appendChild(clone);

                    // Special handling for sheet containers - scale to fit window
                    if (isSheet) {
                        // Get the sheet page and background
                        const sheetPage = clone.querySelector('.sheet-page');
                        const sheetBackground = clone.querySelector('.sheet-background');
                        const sheetFields = clone.querySelector('.sheet-fields');
                        const img = clone.querySelector('.sheet-background img');

                        // Base width that coordinates were designed for
                        const baseWidth = isMonster ? 3840 : 800;

                        // Function to scale sheet to fit window (matching app.js scaleSheetFields logic)
                        const scaleSheetToFit = () => {
                            const windowWidth = popoutWindow.innerWidth;
                            const windowHeight = popoutWindow.innerHeight;

                            // Calculate size to fit window while maintaining aspect ratio
                            let targetWidth, targetHeight;
                            if (windowWidth / windowHeight > sheetAspectRatio) {
                                // Window is wider - constrain by height
                                targetHeight = windowHeight;
                                targetWidth = targetHeight * sheetAspectRatio;
                            } else {
                                // Window is taller - constrain by width
                                targetWidth = windowWidth;
                                targetHeight = targetWidth / sheetAspectRatio;
                            }

                            // Set sizes on container elements
                            clone.style.width = targetWidth + 'px';
                            clone.style.height = targetHeight + 'px';
                            clone.style.position = 'relative';
                            clone.style.overflow = 'hidden';

                            if (sheetPage) {
                                sheetPage.style.width = targetWidth + 'px';
                                sheetPage.style.height = targetHeight + 'px';
                                sheetPage.style.maxWidth = 'none';
                                sheetPage.style.position = 'relative';
                                sheetPage.style.overflow = 'hidden';
                                sheetPage.style.display = 'block';
                            }

                            if (sheetBackground) {
                                sheetBackground.style.width = targetWidth + 'px';
                                sheetBackground.style.height = targetHeight + 'px';
                                sheetBackground.style.position = 'relative';
                                sheetBackground.style.overflow = 'hidden';
                            }

                            if (img) {
                                img.style.width = targetWidth + 'px';
                                img.style.height = 'auto';
                                img.style.maxWidth = 'none';
                                img.style.display = 'block';
                            }

                            // Scale the fields overlay - same logic as scaleSheetFields in app.js
                            if (sheetFields) {
                                const scale = targetWidth / baseWidth;

                                sheetFields.style.position = 'absolute';
                                sheetFields.style.top = '0';
                                sheetFields.style.left = '0';
                                sheetFields.style.width = baseWidth + 'px';
                                sheetFields.style.transform = `scale(${scale})`;
                                sheetFields.style.transformOrigin = 'top left';
                                sheetFields.style.pointerEvents = 'auto';
                            }
                        };

                        // Scale initially with delay for DOM to be ready, and on window resize
                        setTimeout(scaleSheetToFit, 100);
                        setTimeout(scaleSheetToFit, 300); // Second pass to ensure image loaded
                        popoutWindow.addEventListener('resize', scaleSheetToFit);

                        // Also scale when image loads
                        if (img) {
                            img.addEventListener('load', scaleSheetToFit);
                        }

                        // Set up event handlers for skill rolls in pop-out
                        setupPopoutEventHandlers(clone, popoutWindow);
                    }
                }

                // Set up event handlers for the pop-out window
                // Note: These handlers run in the main window context, so we use 'document' directly
                function setupPopoutEventHandlers(container, popoutWin) {
                    const mainDocument = document; // Reference to main window's document

                    // Handle double-click on skill fields to trigger rolls
                    const fields = container.querySelectorAll('.field');
                    fields.forEach(field => {
                        field.addEventListener('dblclick', (e) => {
                            e.preventDefault();
                            const fieldId = field.id;

                            // Find the corresponding field in the main window and trigger its dblclick
                            const mainField = mainDocument.getElementById(fieldId);
                            if (mainField) {
                                // First sync the value from popout to main
                                mainField.value = field.value;

                                // Create and dispatch a dblclick event on the main window's field
                                const dblClickEvent = new MouseEvent('dblclick', {
                                    bubbles: true,
                                    cancelable: true,
                                    view: window
                                });
                                mainField.dispatchEvent(dblClickEvent);
                            }
                        });

                        // Handle right-click context menu - create menu directly in pop-out
                        field.addEventListener('contextmenu', (e) => {
                            e.preventDefault();
                            e.stopPropagation();

                            const fieldId = field.id;
                            const popoutDoc = popoutWin.document;

                            // Sync value to main window
                            const mainField = mainDocument.getElementById(fieldId);
                            if (mainField) {
                                mainField.value = field.value;
                            }

                            // Remove any existing context menu in pop-out
                            const existingMenu = popoutDoc.querySelector('.popout-context-menu');
                            if (existingMenu) existingMenu.remove();

                            // Determine field type and create appropriate menu
                            const isSkillField = fieldId.startsWith('skill_');
                            const isStatField = ['str', 'dex', 'con', 'int', 'pow', 'siz', 'app', 'edu', 'san', 'idea', 'luck', 'know'].includes(fieldId);
                            const isWeaponAttack = fieldId.match(/^weapon\d+_attack$/);

                            if (!isSkillField && !isStatField && !isWeaponAttack) {
                                return; // No context menu for other fields
                            }

                            // Create menu
                            const menu = popoutDoc.createElement('div');
                            menu.className = 'popout-context-menu';
                            menu.style.left = e.clientX + 'px';
                            menu.style.top = e.clientY + 'px';

                            // Get value and name
                            const fieldValue = parseInt(field.value) || 0;
                            let displayName = '';
                            let helpKey = '';

                            if (isSkillField) {
                                const skillName = fieldId.replace('skill_', '');
                                displayName = skillName.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
                                helpKey = 'skill_' + skillName;
                            } else if (isStatField) {
                                displayName = fieldId.toUpperCase();
                                helpKey = 'stat_' + fieldId.toUpperCase();
                            } else if (isWeaponAttack) {
                                const weaponNum = fieldId.match(/\d+/)[0];
                                const weaponNameField = mainDocument.getElementById(`weapon${weaponNum}_name`);
                                displayName = weaponNameField?.value || `Weapon ${weaponNum}`;
                                helpKey = 'skill_combat';
                            }

                            // Roll option
                            const rollOption = popoutDoc.createElement('div');
                            rollOption.className = 'popout-context-menu-item border-bottom';
                            rollOption.textContent = ` Roll (${fieldValue})`;
                            rollOption.onclick = () => {
                                menu.remove();
                                if (typeof window.rollDiceOnServer === 'function') {
                                    window.rollDiceOnServer(`"${displayName}"${fieldValue}`);
                                }
                            };
                            menu.appendChild(rollOption);

                            // Help option
                            const helpOption = popoutDoc.createElement('div');
                            helpOption.className = 'popout-context-menu-item';
                            helpOption.textContent = ' Help';
                            helpOption.onclick = () => {
                                menu.remove();
                                if (typeof window.showHelp === 'function') {
                                    window.showHelp(helpKey);
                                    window.focus();
                                }
                            };
                            menu.appendChild(helpOption);

                            popoutDoc.body.appendChild(menu);

                            // Ensure menu stays on screen
                            const rect = menu.getBoundingClientRect();
                            if (rect.right > popoutWin.innerWidth) {
                                menu.style.left = (popoutWin.innerWidth - rect.width - 5) + 'px';
                            }
                            if (rect.bottom > popoutWin.innerHeight) {
                                menu.style.top = (popoutWin.innerHeight - rect.height - 5) + 'px';
                            }

                            // Close menu when clicking elsewhere
                            const closeMenu = (evt) => {
                                if (!evt.target.closest('.popout-context-menu')) {
                                    menu.remove();
                                    popoutDoc.removeEventListener('click', closeMenu);
                                }
                            };
                            setTimeout(() => popoutDoc.addEventListener('click', closeMenu), 0);
                        });

                        // Sync field value changes back to main window
                        field.addEventListener('input', (e) => {
                            const fieldId = field.id;
                            const mainField = mainDocument.getElementById(fieldId);
                            if (mainField) {
                                mainField.value = field.value;
                                // Trigger input event to update auto-calculations
                                mainField.dispatchEvent(new Event('input', { bubbles: true }));
                            }
                        });

                        field.addEventListener('change', (e) => {
                            const fieldId = field.id;
                            const mainField = mainDocument.getElementById(fieldId);
                            if (mainField) {
                                mainField.value = field.value;
                                mainField.dispatchEvent(new Event('change', { bubbles: true }));
                            }
                        });
                    });

                    // Handle checkbox changes
                    const checkboxes = container.querySelectorAll('input[type="checkbox"]');
                    checkboxes.forEach(checkbox => {
                        checkbox.addEventListener('change', (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                        });

                        // Handle click for cascading checkbox behavior
                        checkbox.addEventListener('click', (e) => {
                            e.preventDefault();
                            const checkboxId = checkbox.id;
                            const mainCheckbox = mainDocument.getElementById(checkboxId);
                            if (mainCheckbox) {
                                // Simulate click on main checkbox
                                mainCheckbox.click();
                                // Sync back the state after cascading logic runs
                                setTimeout(() => {
                                    // Sync all related checkboxes back to popout
                                    const allCheckboxes = container.querySelectorAll('input[type="checkbox"]');
                                    allCheckboxes.forEach(cb => {
                                        const mainCb = mainDocument.getElementById(cb.id);
                                        if (mainCb) {
                                            cb.checked = mainCb.checked;
                                        }
                                    });
                                }, 100);
                            }
                        });

                        // Handle right-click on checkboxes - show help menu in pop-out
                        checkbox.addEventListener('contextmenu', (e) => {
                            e.preventDefault();
                            e.stopPropagation();

                            const checkboxId = checkbox.id;
                            const popoutDoc = popoutWin.document;

                            // Remove any existing context menu in pop-out
                            const existingMenu = popoutDoc.querySelector('.popout-context-menu');
                            if (existingMenu) existingMenu.remove();

                            // Determine help key based on checkbox type
                            let helpKey = '';
                            if (checkboxId.startsWith('mp_')) {
                                helpKey = 'stat_magicPoints';
                            } else if (checkboxId.startsWith('hp_')) {
                                helpKey = 'stat_hitPoints';
                            } else if (checkboxId.startsWith('san_')) {
                                helpKey = 'stat_SAN';
                            } else if (checkboxId.startsWith('check_')) {
                                helpKey = 'stat_XP';
                            } else {
                                return; // No help for other checkboxes
                            }

                            // Create menu
                            const menu = popoutDoc.createElement('div');
                            menu.className = 'popout-context-menu';
                            menu.style.left = e.clientX + 'px';
                            menu.style.top = e.clientY + 'px';

                            // Help option
                            const helpOption = popoutDoc.createElement('div');
                            helpOption.className = 'popout-context-menu-item';
                            helpOption.textContent = ' Help';
                            helpOption.onclick = () => {
                                menu.remove();
                                if (typeof window.showHelp === 'function') {
                                    window.showHelp(helpKey);
                                    window.focus();
                                }
                            };
                            menu.appendChild(helpOption);

                            popoutDoc.body.appendChild(menu);

                            // Ensure menu stays on screen
                            const rect = menu.getBoundingClientRect();
                            if (rect.right > popoutWin.innerWidth) {
                                menu.style.left = (popoutWin.innerWidth - rect.width - 5) + 'px';
                            }
                            if (rect.bottom > popoutWin.innerHeight) {
                                menu.style.top = (popoutWin.innerHeight - rect.height - 5) + 'px';
                            }

                            // Close menu when clicking elsewhere
                            const closeMenu = (evt) => {
                                if (!evt.target.closest('.popout-context-menu')) {
                                    menu.remove();
                                    popoutDoc.removeEventListener('click', closeMenu);
                                }
                            };
                            setTimeout(() => popoutDoc.addEventListener('click', closeMenu), 0);
                        });
                    });
                }

                // Add polling sync and input handling for Chat panel
                if (panelId === 'chatPanel') {
                    const script = popoutWindow.document.createElement('script');
                    script.textContent = `
                            (function() {
                                // Polling sync for receiving messages
                                var lastSyncCount = 0;
                                var syncInterval = setInterval(function() {
                                    try {
                                        if (!window.opener || window.opener.closed) {
                                            clearInterval(syncInterval);
                                            return;
                                        }
                                        var mainChatLog = window.opener.document.getElementById('chatMessagesLog');
                                        var popoutChatLog = document.getElementById('chatMessagesLog') ||
                                                            document.querySelector('.chat-messages-log');
                                        if (mainChatLog && popoutChatLog) {
                                            var mainCount = mainChatLog.children.length;
                                            if (mainCount > lastSyncCount) {
                                                // New messages detected - sync them
                                                var newMsgCount = mainCount - lastSyncCount;
                                                for (var i = mainCount - newMsgCount; i < mainCount; i++) {
                                                    var newMsg = mainChatLog.children[i];
                                                    if (newMsg) {
                                                        var clone = newMsg.cloneNode(true);
                                                        popoutChatLog.appendChild(clone);
                                                    }
                                                }
                                                lastSyncCount = mainCount;
                                                // Auto-scroll to bottom
                                                popoutChatLog.scrollTop = popoutChatLog.scrollHeight;
                                            }
                                        }
                                    } catch(e) {}
                                }, 500);

                                // Send message function - uses main window's input and send
                                function sendMessage() {
                                    try {
                                        var popoutInput = document.getElementById('chatMessage');
                                        var mainInput = window.opener.document.getElementById('chatMessage');
                                        var mainSendBtn = window.opener.document.getElementById('sendChat');
                                        if (popoutInput && mainInput && mainSendBtn && popoutInput.value.trim()) {
                                            // Copy message to main window's input and click send
                                            mainInput.value = popoutInput.value;
                                            mainSendBtn.click();
                                            popoutInput.value = '';
                                        }
                                    } catch(e) {}
                                }

                                // Connect send button
                                var sendBtn = document.getElementById('sendChat');
                                if (sendBtn) {
                                    sendBtn.onclick = function(e) {
                                        e.preventDefault();
                                        sendMessage();
                                    };
                                }

                                // Connect Enter key
                                var chatInput = document.getElementById('chatMessage');
                                if (chatInput) {
                                    chatInput.onkeypress = function(e) {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            sendMessage();
                                        }
                                    };
                                }
                            })();
                        `;
                    popoutWindow.document.body.appendChild(script);
                }

                // Keep the source panel hidden even if another window observer
                // reapplies its open-class display rule while the popout is active.
                panel.style.setProperty('display', 'none', 'important');
                panel.classList.remove('open');
                panel.dataset.poppedOut = 'true';
                if (typeof window.syncVellumPanelLifecycle === 'function') {
                    window.syncVellumPanelLifecycle(panel, 'popout-opened', 'detached');
                }

                // Save popout state
                savePopoutState(panelId, true);

                // Monitor for window close
                const checkClosed = setInterval(() => {
                    if (popoutWindow.closed) {
                        clearInterval(checkClosed);
                        if (poppedOutWindows[panelId] === popoutWindow) {
                            dockPanel(panelId);
                        }
                    }
                }, 500);
            };

            // Dock a popped-out panel back into main window
            window.dockPanel = function (panelId) {
                const panel = document.getElementById(panelId);
                if (!panel) return;

                // Close popout window if still open
                if (poppedOutWindows[panelId] && !poppedOutWindows[panelId].closed) {
                    poppedOutWindows[panelId].close();
                }
                delete poppedOutWindows[panelId];

                // Show the panel again
                delete panel.dataset.poppedOut;

                // Show panel using correct display method (open class or inline block)
                showPanelDisplay(panel);

                // Bring to front
                if (window.bringToFront) {
                    window.bringToFront(panel);
                }

                // Save popout state
                savePopoutState(panelId, false);

                // Show notification
                if (typeof showExperienceNotification === 'function') {
                    showExperienceNotification('Panel docked', '#4CAF50');
                }
            };

            // Get styles for popout window
            function getPopoutStyles() {
                // Extract relevant styles from main document
                const styles = [];
                try {
                    for (const sheet of document.styleSheets) {
                        try {
                            for (const rule of sheet.cssRules) {
                                const selector = rule.selectorText || '';
                                // Include relevant panel styles
                                if (selector.includes('dice-') ||
                                    selector.includes('chat-') ||
                                    selector.includes('keeper-') ||
                                    selector.includes('calculator') ||
                                    selector.includes('web-browser') ||
                                    selector.includes('media-player') ||
                                    selector.includes('raw-command') ||
                                    selector.includes('btn') ||
                                    selector.includes('input') ||
                                    selector.includes('textarea') ||
                                    selector.includes('select') ||
                                    selector.includes('quick-roll') ||
                                    selector.includes('handout') ||
                                    selector.includes('player-') ||
                                    selector.includes('roll-history') ||
                                    selector.includes('label') ||
                                    selector.includes('checkbox') ||
                                    selector.includes('initiative') ||
                                    selector.includes('broadcast') ||
                                    selector.includes('sheet-') ||
                                    selector.includes('field') ||
                                    selector.includes('.active') ||
                                    selector.includes('.hidden') ||
                                    selector.includes('mp-') ||
                                    selector.includes('hp-') ||
                                    selector.includes('san-') ||
                                    selector.includes('skill-') ||
                                    selector.includes('weapon') ||
                                    selector.includes('portrait') ||
                                    selector.includes('stat') ||
                                    selector.includes('datalist')) {
                                    styles.push(rule.cssText);
                                }
                            }
                        } catch (e) {
                            // Cross-origin stylesheets may throw
                        }
                    }
                } catch (e) {
                    // Fallback if stylesheet access fails
                }
                return styles.join('\n');
            }

            // Get essential sheet styles as fallback
            function getSheetFallbackStyles() {
                return `
                        .sheet-content-wrapper {
                            position: relative;
                            overflow: hidden;
                        }
                        .sheet-page {
                            position: relative;
                            overflow: hidden;
                        }
                        .sheet-page.active {
                            display: block;
                        }
                        .sheet-background {
                            position: relative;
                            width: 100%;
                        }
                        .sheet-background img {
                            display: block;
                            width: 100%;
                            height: auto;
                        }
                        .sheet-fields {
                            position: absolute;
                            top: 0;
                            left: 0;
                            width: 800px;
                            pointer-events: auto;
                        }
                        .field {
                            position: absolute;
                            background: rgba(255, 255, 255, 0.7);
                            border: 1px solid transparent;
                            font-size: 12px;
                            padding: 2px 4px;
                            box-sizing: border-box;
                        }
                        .field:focus {
                            background: rgba(255, 255, 200, 0.9);
                            border: 1px solid #4CAF50;
                            outline: none;
                        }
                        .field.small {
                            font-size: 10px;
                            padding: 1px 2px;
                        }
                        .field.tiny {
                            font-size: 9px;
                            padding: 0 1px;
                        }
                        input[type="checkbox"] {
                            cursor: pointer;
                            accent-color: #4CAF50;
                        }
                        .mp-checkbox, .hp-checkbox, .san-checkbox, .skill-check {
                            position: absolute;
                            width: 16px;
                            height: 16px;
                            cursor: pointer;
                            accent-color: #4CAF50;
                        }
                        .hidden {
                            display: none !important;
                        }
                        textarea.field {
                            resize: none;
                            overflow: hidden;
                        }
                    `;
            }

            // Save popout state to localStorage
            function savePopoutState(panelId, isPoppedOut) {
                const states = JSON.parse(appStorage.getItem(POPOUT_STATE_KEY) || '{}');
                states[panelId] = isPoppedOut;
                appStorage.setItem(POPOUT_STATE_KEY, JSON.stringify(states));
            }

            // Check if a panel was popped out in previous session
            window.wasPoppedOut = function (panelId) {
                const states = JSON.parse(appStorage.getItem(POPOUT_STATE_KEY) || '{}');
                return states[panelId] === true;
            };

            // Clear all popout states (used on page unload to prevent orphan states)
            function clearPopoutStates() {
                appStorage.removeItem(POPOUT_STATE_KEY);
            }

            // Clear popout states on page unload (panels will dock on reload anyway)
            window.addEventListener('beforeunload', clearPopoutStates);

            // Add pop-out buttons to panel headers
            function addPopoutButtons() {
                // Only enable pop-out for static panels (no real-time updates)
                // Disabled: sheets (CSS conflicts), player rolls (real-time), chat (real-time), dice roller (real-time)
                const panelConfigs = [
                    { id: 'calculatorPanel', headerSelector: '.calculator-header .panel-controls' },
                    { id: 'rawCommandPanel', headerSelector: '.raw-command-header .panel-controls' },
                    // Chat - enabled with real-time sync support
                    { id: 'chatPanel', headerSelector: '.chat-header .panel-controls' }
                    // Disabled - real-time updates don't work with clone-based pop-outs:
                    // { id: 'keeperSheetsPanel', headerSelector: '.keeper-panel-header .panel-controls' },
                    // Sheet pop-outs disabled - too many CSS conflicts with sanity grids etc.
                    // { id: 'sheetContainerFront', headerSelector: '.sheet-header .panel-controls' },
                    // { id: 'sheetContainerBack', headerSelector: '.sheet-header .panel-controls' },
                    // { id: 'sheetContainerMonster', headerSelector: '.sheet-header .panel-controls' }
                ];

                panelConfigs.forEach(config => {
                    const panel = document.getElementById(config.id);
                    if (!panel) return;

                    const header = panel.querySelector(config.headerSelector);
                    if (!header) return;

                    // Check if button already exists
                    if (header.querySelector('.btn-popout')) return;

                    // Create pop-out button
                    const popoutBtn = document.createElement('button');
                    popoutBtn.className = 'btn-popout';
                    popoutBtn.title = 'Pop out to separate window';
                    popoutBtn.textContent = '\u29C9';
                    popoutBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        window.popOutPanel(config.id);
                    });

                    // Insert before first button or at start
                    const firstBtn = header.querySelector('button');
                    if (firstBtn) {
                        header.insertBefore(popoutBtn, firstBtn);
                    } else {
                        header.appendChild(popoutBtn);
                    }
                });
            }

            // Initialize pop-out buttons when DOM is ready
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', addPopoutButtons);
            } else {
                setTimeout(addPopoutButtons, 100);
            }

            installedApi = Object.freeze({
                getWindow: window.getPopoutWindow,
                isPoppedOut: window.isPanelPoppedOut,
                popOut: window.popOutPanel,
                dock: window.dockPanel,
                wasPoppedOut: window.wasPoppedOut,
                addButtons: addPopoutButtons
            });
            return installedApi;
        }
    });
})(window);
