/**
 * Custom Dialog System
 * Replaces browser default alert(), confirm(), and prompt() with styled dialogs
 * that match the application's panel appearance.
 */

// Track current dialog for cleanup
let currentDialog = null;
let customDialogQueue = Promise.resolve();

function enqueueCustomDialog(show) {
    const request = customDialogQueue.then(show);
    customDialogQueue = request.then(() => undefined, () => undefined);
    return request;
}

function showCustomAlert(message, options) {
    return enqueueCustomDialog(() => showCustomAlertNow(message, options));
}

function showCustomConfirm(message, options) {
    return enqueueCustomDialog(() => showCustomConfirmNow(message, options));
}

function showCustomPrompt(message, options) {
    return enqueueCustomDialog(() => showCustomPromptNow(message, options));
}

/**
 * Creates the base dialog HTML structure
 * @param {Object} options - Dialog configuration
 * @returns {HTMLElement} The dialog overlay element
 */
function createDialogBase(options) {
    const {
        title = 'Alert',
        message = '',
        type = 'info', // info, warning, danger, success
        icon = 'ℹ️'
    } = options;

    const overlay = document.createElement('div');
    overlay.className = 'custom-dialog-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'custom-dialog';

    dialog.innerHTML = `
        <div class="custom-dialog-header ${type}">
            <span class="dialog-icon">${icon}</span>
            <h3>${title}</h3>
        </div>
        <div class="custom-dialog-body">
            <p class="custom-dialog-message">${message}</p>
        </div>
        <div class="custom-dialog-footer"></div>
    `;

    overlay.appendChild(dialog);
    var header = dialog.querySelector('.custom-dialog-header');
    if (header) makeDialogDraggable(header, dialog);
    return overlay;
}

/**
 * Closes and removes the current dialog
 */
function closeDialog() {
    if (currentDialog) {
        // Capture reference to THIS dialog before any async operations
        const dialogToClose = currentDialog;
        currentDialog = null; // Clear immediately so new dialogs can open
        dialogToClose.inert = true;
        dialogToClose.style.pointerEvents = 'none';
        dialogToClose.setAttribute('aria-hidden', 'true');
        dialogToClose.querySelectorAll('button').forEach(button => { button.disabled = true; });

        dialogToClose.style.animation = 'fadeOut 0.15s ease';
        setTimeout(() => {
            if (dialogToClose && dialogToClose.parentNode) {
                dialogToClose.parentNode.removeChild(dialogToClose);
            }
        }, 150);
    }
}

/**
 * Make a dialog draggable by its header/titlebar.
 * On first drag, switches from flex-centering to fixed positioning.
 */
function makeDialogDraggable(handle, dialog) {
    var offsetX, offsetY, isDragging = false;
    handle.style.cursor = 'move';

    function onMouseDown(e) {
        if (e.target.tagName === 'BUTTON' || e.target.tagName === 'INPUT') return;
        isDragging = true;
        var rect = dialog.getBoundingClientRect();
        dialog.style.position = 'fixed';
        dialog.style.margin = '0';
        dialog.style.top = rect.top + 'px';
        dialog.style.left = rect.left + 'px';
        offsetX = e.clientX - rect.left;
        offsetY = e.clientY - rect.top;
        e.preventDefault();
    }

    function onMouseMove(e) {
        if (!isDragging) return;
        var newLeft = e.clientX - offsetX;
        var newTop = e.clientY - offsetY;
        newTop = Math.max(0, newTop);
        dialog.style.left = newLeft + 'px';
        dialog.style.top = newTop + 'px';
    }

    function onMouseUp() {
        isDragging = false;
    }

    handle.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
}

/**
 * Show a custom alert dialog (replacement for browser alert())
 * @param {string} message - The message to display
 * @param {Object} options - Optional configuration
 * @returns {Promise<void>} Resolves when dialog is closed
 */
function showCustomAlertNow(message, options = {}) {
    return new Promise((resolve) => {
        const {
            title = 'Notice',
            type = 'info',
            icon = 'ℹ️',
            buttonText = 'OK'
        } = options;

        // Close any existing dialog
        if (currentDialog) {
            currentDialog.remove();
        }

        const overlay = createDialogBase({ title, message, type, icon });
        const footer = overlay.querySelector('.custom-dialog-footer');

        const okButton = document.createElement('button');
        okButton.className = 'custom-dialog-btn custom-dialog-btn-primary';
        okButton.textContent = buttonText;
        okButton.onclick = () => {
            closeDialog();
            resolve();
        };

        footer.appendChild(okButton);

        document.body.appendChild(overlay);
        currentDialog = overlay;

        // Focus the OK button after a short delay
        setTimeout(() => okButton.focus(), 50);

        // Close on Escape or Enter key
        const handleKeydown = (e) => {
            // Only handle if this dialog is still current
            if (currentDialog !== overlay) {
                document.removeEventListener('keydown', handleKeydown);
                return;
            }
            if (e.key === 'Escape' || e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve();
            }
        };
        document.addEventListener('keydown', handleKeydown);
    });
}

/**
 * Show a custom confirm dialog (replacement for browser confirm())
 * @param {string} message - The message to display
 * @param {Object} options - Optional configuration
 * @returns {Promise<boolean>} Resolves to true if confirmed, false if cancelled
 */
function showCustomConfirmNow(message, options = {}) {
    return new Promise((resolve) => {
        const {
            title = 'Confirm',
            type = 'warning',
            icon = '⚠️',
            confirmText = 'OK',
            cancelText = 'Cancel',
            confirmDanger = false
        } = options;

        // Close any existing dialog
        if (currentDialog) {
            currentDialog.remove();
        }

        const overlay = createDialogBase({ title, message, type, icon });
        const footer = overlay.querySelector('.custom-dialog-footer');

        const cancelButton = document.createElement('button');
        cancelButton.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelButton.textContent = cancelText;
        cancelButton.onclick = () => {
            closeDialog();
            resolve(false);
        };

        const confirmButton = document.createElement('button');
        confirmButton.className = `custom-dialog-btn ${confirmDanger ? 'custom-dialog-btn-danger' : 'custom-dialog-btn-primary'}`;
        confirmButton.textContent = confirmText;
        confirmButton.onclick = () => {
            closeDialog();
            resolve(true);
        };

        footer.appendChild(cancelButton);
        footer.appendChild(confirmButton);

        document.body.appendChild(overlay);
        currentDialog = overlay;

        // Focus the confirm button after a short delay
        setTimeout(() => confirmButton.focus(), 50);

        // Handle keyboard
        const handleKeydown = (e) => {
            // Only handle if this dialog is still current
            if (currentDialog !== overlay) {
                document.removeEventListener('keydown', handleKeydown);
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve(false);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve(true);
            }
        };
        document.addEventListener('keydown', handleKeydown);

        // Click outside to cancel
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve(false);
            }
        });
    });
}

/**
 * Show a custom prompt dialog (replacement for browser prompt())
 * @param {string} message - The message/label to display
 * @param {Object} options - Optional configuration
 * @returns {Promise<string|null>} Resolves to input value if confirmed, null if cancelled
 */
function showCustomPromptNow(message, options = {}) {
    return new Promise((resolve) => {
        const {
            title = 'Input',
            type = 'info',
            icon = '✏️',
            defaultValue = '',
            placeholder = '',
            confirmText = 'OK',
            cancelText = 'Cancel',
            inputType = 'text'
        } = options;

        // Close any existing dialog
        if (currentDialog) {
            currentDialog.remove();
        }

        const overlay = createDialogBase({ title, message, type, icon });
        const body = overlay.querySelector('.custom-dialog-body');
        const footer = overlay.querySelector('.custom-dialog-footer');

        // Add input field
        const input = document.createElement('input');
        input.type = inputType === 'password' ? 'password' : 'text';
        input.className = 'custom-dialog-input';
        input.value = defaultValue;
        input.placeholder = placeholder;
        body.appendChild(input);

        const cancelButton = document.createElement('button');
        cancelButton.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelButton.textContent = cancelText;
        cancelButton.onclick = () => {
            closeDialog();
            resolve(null);
        };

        const confirmButton = document.createElement('button');
        confirmButton.className = 'custom-dialog-btn custom-dialog-btn-primary';
        confirmButton.textContent = confirmText;
        confirmButton.onclick = () => {
            closeDialog();
            resolve(input.value);
        };

        footer.appendChild(cancelButton);
        footer.appendChild(confirmButton);

        document.body.appendChild(overlay);
        currentDialog = overlay;

        // Focus the input after a short delay to ensure dialog is rendered
        setTimeout(() => {
            input.focus();
            input.select();
        }, 50);

        // Handle keyboard
        const handleKeydown = (e) => {
            // Only handle if this dialog is still current
            if (currentDialog !== overlay) {
                document.removeEventListener('keydown', handleKeydown);
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve(null);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve(input.value);
            }
        };
        document.addEventListener('keydown', handleKeydown);

        // Click outside to cancel
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve(null);
            }
        });
    });
}

/**
 * Show a save options dialog for character export
 * @param {string} characterName - The name of the character being saved
 * @returns {Promise<{saveType: 'character'|'all'|null, dontAskAgain: boolean}>}
 */
function showSaveOptionsDialog(characterName) {
    return new Promise((resolve) => {
        // Check if user has a saved preference
        const savedPref = appStorage.getItem('coc_save_preference');
        if (savedPref) {
            resolve({ saveType: savedPref, dontAskAgain: true });
            return;
        }

        // Close any existing dialog
        if (currentDialog) {
            currentDialog.remove();
        }

        const overlay = document.createElement('div');
        overlay.className = 'custom-dialog-overlay';

        const dialog = document.createElement('div');
        dialog.className = 'custom-dialog';

        dialog.innerHTML = `
            <div class="custom-dialog-header info">
                <span class="dialog-icon">💾</span>
                <h3>Save Options</h3>
            </div>
            <div class="custom-dialog-body">
                <p class="custom-dialog-message">What would you like to save for "${characterName}"?</p>
                <div class="save-options-container" style="margin: 15px 0;">
                    <label class="save-option-label" style="display: flex; align-items: flex-start; padding: 12px; margin-bottom: 10px; background: #f5f5f5; border-radius: 8px; cursor: pointer; border: 2px solid transparent; transition: all 0.2s;">
                        <input type="radio" name="saveType" value="character" checked style="margin-right: 12px; margin-top: 3px; accent-color: #4CAF50;">
                        <div>
                            <strong style="display: block; margin-bottom: 4px;">📄 Character Sheet Only</strong>
                            <span style="font-size: 12px; color: #666;">Save only the character data and portrait</span>
                        </div>
                    </label>
                    <label class="save-option-label" style="display: flex; align-items: flex-start; padding: 12px; margin-bottom: 10px; background: #f5f5f5; border-radius: 8px; cursor: pointer; border: 2px solid transparent; transition: all 0.2s;">
                        <input type="radio" name="saveType" value="all" style="margin-right: 12px; margin-top: 3px; accent-color: #4CAF50;">
                        <div>
                            <strong style="display: block; margin-bottom: 4px;">📦 Full Backup</strong>
                            <span style="font-size: 12px; color: #666;">Character + Settings + Notepad + Handouts + All preferences</span>
                        </div>
                    </label>
                </div>
                <label class="dont-ask-label" style="display: flex; align-items: center; padding: 10px; background: #e8f5e9; border-radius: 6px; cursor: pointer; font-size: 13px;">
                    <input type="checkbox" id="saveOptionsDontAsk" style="margin-right: 10px; accent-color: #4CAF50;">
                    <span>Don't ask me again (remember this choice)</span>
                </label>
            </div>
            <div class="custom-dialog-footer"></div>
        `;

        overlay.appendChild(dialog);

        const footer = dialog.querySelector('.custom-dialog-footer');

        const cancelButton = document.createElement('button');
        cancelButton.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelButton.textContent = 'Cancel';
        cancelButton.onclick = () => {
            closeDialog();
            resolve({ saveType: null, dontAskAgain: false });
        };

        const saveButton = document.createElement('button');
        saveButton.className = 'custom-dialog-btn custom-dialog-btn-primary';
        saveButton.textContent = 'Save';
        saveButton.onclick = () => {
            const selectedType = dialog.querySelector('input[name="saveType"]:checked').value;
            const dontAsk = dialog.querySelector('#saveOptionsDontAsk').checked;

            if (dontAsk) {
                appStorage.setItem('coc_save_preference', selectedType);
            }

            closeDialog();
            resolve({ saveType: selectedType, dontAskAgain: dontAsk });
        };

        footer.appendChild(cancelButton);
        footer.appendChild(saveButton);

        // Add hover effect for options
        const styleEl = document.createElement('style');
        styleEl.textContent = `
            .save-option-label:hover { background: #e8f5e9 !important; border-color: #4CAF50 !important; }
            .save-option-label:has(input:checked) { background: #e8f5e9 !important; border-color: #4CAF50 !important; }
        `;
        dialog.appendChild(styleEl);

        document.body.appendChild(overlay);
        currentDialog = overlay;

        // Focus the save button
        setTimeout(() => saveButton.focus(), 50);

        // Handle keyboard
        const handleKeydown = (e) => {
            if (currentDialog !== overlay) {
                document.removeEventListener('keydown', handleKeydown);
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve({ saveType: null, dontAskAgain: false });
            } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                saveButton.click();
            }
        };
        document.addEventListener('keydown', handleKeydown);

        // Click outside to cancel
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve({ saveType: null, dontAskAgain: false });
            }
        });
    });
}

/**
 * Show a load options dialog for importing full backup files
 * @param {string} fileName - The name of the file being loaded
 * @returns {Promise<{loadType: 'character'|'all'|null, dontAskAgain: boolean}>}
 */
function showLoadOptionsDialog(fileName) {
    return new Promise((resolve) => {
        // Check if user has a saved preference
        const savedPref = appStorage.getItem('coc_load_preference');
        if (savedPref) {
            resolve({ loadType: savedPref, dontAskAgain: true });
            return;
        }

        // Close any existing dialog
        if (currentDialog) {
            currentDialog.remove();
        }

        const overlay = document.createElement('div');
        overlay.className = 'custom-dialog-overlay';

        const dialog = document.createElement('div');
        dialog.className = 'custom-dialog';

        dialog.innerHTML = `
            <div class="custom-dialog-header info">
                <span class="dialog-icon">📂</span>
                <h3>Import Options</h3>
            </div>
            <div class="custom-dialog-body">
                <p class="custom-dialog-message">This file contains a full backup. What would you like to import?</p>
                <p style="font-size: 12px; color: #666; margin-bottom: 15px;">File: ${fileName}</p>
                <div class="load-options-container" style="margin: 15px 0;">
                    <label class="load-option-label" style="display: flex; align-items: flex-start; padding: 12px; margin-bottom: 10px; background: #f5f5f5; border-radius: 8px; cursor: pointer; border: 2px solid transparent; transition: all 0.2s;">
                        <input type="radio" name="loadType" value="character" checked style="margin-right: 12px; margin-top: 3px; accent-color: #4CAF50;">
                        <div>
                            <strong style="display: block; margin-bottom: 4px;">📄 Character Sheet Only</strong>
                            <span style="font-size: 12px; color: #666;">Import only the character data and portrait</span>
                        </div>
                    </label>
                    <label class="load-option-label" style="display: flex; align-items: flex-start; padding: 12px; margin-bottom: 10px; background: #f5f5f5; border-radius: 8px; cursor: pointer; border: 2px solid transparent; transition: all 0.2s;">
                        <input type="radio" name="loadType" value="all" style="margin-right: 12px; margin-top: 3px; accent-color: #4CAF50;">
                        <div>
                            <strong style="display: block; margin-bottom: 4px;">📦 Full Restore</strong>
                            <span style="font-size: 12px; color: #666;">Restore character + Settings + Notepad + Handouts + All preferences</span>
                        </div>
                    </label>
                </div>
                <label class="dont-ask-label" style="display: flex; align-items: center; padding: 10px; background: #fff3e0; border-radius: 6px; cursor: pointer; font-size: 13px;">
                    <input type="checkbox" id="loadOptionsDontAsk" style="margin-right: 10px; accent-color: #4CAF50;">
                    <span>Don't ask me again (remember this choice)</span>
                </label>
            </div>
            <div class="custom-dialog-footer"></div>
        `;

        overlay.appendChild(dialog);

        const footer = dialog.querySelector('.custom-dialog-footer');

        const cancelButton = document.createElement('button');
        cancelButton.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelButton.textContent = 'Cancel';
        cancelButton.onclick = () => {
            closeDialog();
            resolve({ loadType: null, dontAskAgain: false });
        };

        const importButton = document.createElement('button');
        importButton.className = 'custom-dialog-btn custom-dialog-btn-primary';
        importButton.textContent = 'Import';
        importButton.onclick = () => {
            const selectedType = dialog.querySelector('input[name="loadType"]:checked').value;
            const dontAsk = dialog.querySelector('#loadOptionsDontAsk').checked;

            if (dontAsk) {
                appStorage.setItem('coc_load_preference', selectedType);
            }

            closeDialog();
            resolve({ loadType: selectedType, dontAskAgain: dontAsk });
        };

        footer.appendChild(cancelButton);
        footer.appendChild(importButton);

        // Add hover effect for options
        const styleEl = document.createElement('style');
        styleEl.textContent = `
            .load-option-label:hover { background: #fff3e0 !important; border-color: #FF9800 !important; }
            .load-option-label:has(input:checked) { background: #fff3e0 !important; border-color: #FF9800 !important; }
        `;
        dialog.appendChild(styleEl);

        document.body.appendChild(overlay);
        currentDialog = overlay;

        // Focus the import button
        setTimeout(() => importButton.focus(), 50);

        // Handle keyboard
        const handleKeydown = (e) => {
            if (currentDialog !== overlay) {
                document.removeEventListener('keydown', handleKeydown);
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve({ loadType: null, dontAskAgain: false });
            } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                importButton.click();
            }
        };
        document.addEventListener('keydown', handleKeydown);

        // Click outside to cancel
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                document.removeEventListener('keydown', handleKeydown);
                closeDialog();
                resolve({ loadType: null, dontAskAgain: false });
            }
        });
    });
}

/**
 * Reset save/load preferences (for settings menu)
 */
function resetSaveLoadPreferences() {
    appStorage.removeItem('coc_save_preference');
    appStorage.removeItem('coc_load_preference');
}

// ===== SAVE DESTINATION DIALOG =====

/**
 * Show save destination choice: download vs mounted storage.
 * @param {string} characterName
 * @returns {Promise<{destination: 'download'|'server'|null, rememberChoice: boolean}>}
 */
function showSaveDestinationDialog(characterName) {
    return new Promise((resolve) => {
        const savedDest = appStorage.getItem('coc_save_destination');
        if (savedDest) {
            resolve({
                destination: savedDest,
                rememberChoice: true,
                mount: savedDest === 'vfs' ? 'home' : (savedDest === 'server' ? 'server' : 'device'),
                displayPath: savedDest === 'vfs' ? 'home:/' : (savedDest === 'server' ? 'server:/' : 'This Device')
            });
            return;
        }

        if (currentDialog) currentDialog.remove();

        const overlay = document.createElement('div');
        overlay.className = 'custom-dialog-overlay';

        const dialog = document.createElement('div');
        dialog.className = 'custom-dialog';
        dialog.innerHTML = `
            <div class="custom-dialog-header info">
                <span class="dialog-icon">💾</span>
                <h3>Save Destination</h3>
            </div>
            <div class="custom-dialog-body">
                <p class="custom-dialog-message">Where would you like to save "${characterName}"?</p>
                <div style="margin: 15px 0;">
                    <label class="save-option-label" style="display: flex; align-items: flex-start; padding: 12px; margin-bottom: 10px; background: #f5f5f5; border-radius: 8px; cursor: pointer; border: 2px solid transparent;">
                        <input type="radio" name="saveDest" value="download" checked style="margin-right: 12px; margin-top: 3px; accent-color: #4CAF50;">
                        <div>
                            <strong style="display: block; margin-bottom: 4px;">📥 Save to This Device</strong>
                            <span style="font-size: 12px; color: #666;">Save through the browser to your device</span>
                        </div>
                    </label>
                    <label class="save-option-label" style="display: flex; align-items: flex-start; padding: 12px; margin-bottom: 10px; background: #f5f5f5; border-radius: 8px; cursor: pointer; border: 2px solid transparent;">
                        <input type="radio" name="saveDest" value="vfs" style="margin-right: 12px; margin-top: 3px; accent-color: #4CAF50;">
                        <div>
                            <strong style="display: block; margin-bottom: 4px;">💾 Save to Home</strong>
                            <span style="font-size: 12px; color: #666;">Save to your Vellum OS home storage</span>
                        </div>
                    </label>
                    <label class="save-option-label" style="display: flex; align-items: flex-start; padding: 12px; margin-bottom: 10px; background: #f5f5f5; border-radius: 8px; cursor: pointer; border: 2px solid transparent;">
                        <input type="radio" name="saveDest" value="server" style="margin-right: 12px; margin-top: 3px; accent-color: #4CAF50;">
                        <div>
                            <strong style="display: block; margin-bottom: 4px;">🌐 Save to Server</strong>
                            <span style="font-size: 12px; color: #666;">Save to your server storage (accessible from any device)</span>
                        </div>
                    </label>
                </div>
                <label class="dont-ask-label" style="display: flex; align-items: center; padding: 10px; background: #e8f5e9; border-radius: 6px; cursor: pointer; font-size: 13px;">
                    <input type="checkbox" class="save-dest-remember" style="margin-right: 10px; accent-color: #4CAF50;">
                    <span>Remember my choice</span>
                </label>
            </div>
            <div class="custom-dialog-footer"></div>
        `;

        overlay.appendChild(dialog);
        const footer = dialog.querySelector('.custom-dialog-footer');

        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        footer.appendChild(cancelBtn);

        const continueBtn = document.createElement('button');
        continueBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        continueBtn.textContent = 'Continue';
        footer.appendChild(continueBtn);

        document.body.appendChild(overlay);
        currentDialog = overlay;

        const doCancel = () => { closeDialog(); resolve({ destination: null, rememberChoice: false }); };
        const doConfirm = () => {
            const dest = dialog.querySelector('input[name="saveDest"]:checked').value;
            const remember = dialog.querySelector('.save-dest-remember').checked;
            if (remember) appStorage.setItem('coc_save_destination', dest);
            closeDialog();
            resolve({
                destination: dest,
                rememberChoice: remember,
                mount: dest === 'vfs' ? 'home' : (dest === 'server' ? 'server' : 'device'),
                displayPath: dest === 'vfs' ? 'home:/' : (dest === 'server' ? 'server:/' : 'This Device')
            });
        };

        cancelBtn.onclick = doCancel;
        continueBtn.onclick = doConfirm;
        setTimeout(() => continueBtn.focus(), 50);

        const handleKeydown = (e) => {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doCancel(); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doConfirm(); }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); doCancel(); } });
    });
}

/**
 * Show load source choice: from This Device, Home, or Server.
 * Server option shown when explicitly requested, or by default when logged in.
 * Home is always available.
 * @param {Object} options - { forcePrompt?: boolean, showServer?: boolean, title?: string, message?: string, fileLabel?: string, fileDescription?: string, vfsLabel?: string, vfsDescription?: string, serverLabel?: string, serverDescription?: string }
 * @returns {Promise<{source: 'file'|'server'|'vfs'|null}>}
 */
function showLoadSourceDialog(options) {
    options = options || {};
    const forcePrompt = !!options.forcePrompt;
    const showServerOption = options.showServer;
    const title = String(options.title || 'Load Character').trim() || 'Load Character';
    const message = String(options.message || 'Where would you like to load from?').trim() || 'Where would you like to load from?';
    const fileLabel = String(options.fileLabel || '\uD83D\uDCE5 Open from This Device').trim() || '\uD83D\uDCE5 Open from This Device';
    const fileDescription = String(options.fileDescription || 'Open a .json file from your computer').trim() || 'Open a .json file from your computer';
    const vfsLabel = String(options.vfsLabel || '\uD83D\uDCBE Load from Home').trim() || '\uD83D\uDCBE Load from Home';
    const vfsDescription = String(options.vfsDescription || 'Browse your Vellum OS home storage').trim() || 'Browse your Vellum OS home storage';
    const serverLabel = String(options.serverLabel || '\uD83C\uDF10 Load from Server').trim() || '\uD83C\uDF10 Load from Server';
    const serverDescription = String(options.serverDescription || 'Browse your server storage').trim() || 'Browse your server storage';
    return new Promise((resolve) => {
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;
        const serverAvailable = showServerOption === true
            ? true
            : (showServerOption === false ? false : isLoggedIn);

        // Check remembered preference (unless forced prompt)
        if (!forcePrompt) {
            const savedSource = appStorage.getItem('coc_load_source');
            if (savedSource) {
                // If remembered source is 'server' but not logged in, ignore it
                if (savedSource === 'server' && !serverAvailable) {
                    // fall through to show dialog
                } else {
                    resolve({
                        source: savedSource,
                        mount: savedSource === 'vfs' ? 'home' : (savedSource === 'server' ? 'server' : 'device'),
                        displayPath: savedSource === 'vfs' ? 'home:/' : (savedSource === 'server' ? 'server:/' : 'This Device')
                    });
                    return;
                }
            }
        }

        if (currentDialog) currentDialog.remove();

        const serverDisplay = serverAvailable ? 'flex' : 'none';

        const overlay = document.createElement('div');
        overlay.className = 'custom-dialog-overlay';

        const dialog = document.createElement('div');
        dialog.className = 'custom-dialog';
        dialog.innerHTML = `
            <div class="custom-dialog-header info">
                <span class="dialog-icon">\uD83D\uDCC2</span>
                <h3>${escapeHtml(title)}</h3>
            </div>
            <div class="custom-dialog-body">
                <p class="custom-dialog-message">${escapeHtml(message)}</p>
                <div style="margin: 15px 0;">
                    <label class="save-option-label" style="display: flex; align-items: flex-start; padding: 12px; margin-bottom: 10px; background: #f5f5f5; border-radius: 8px; cursor: pointer; border: 2px solid transparent;">
                        <input type="radio" name="loadSource" value="file" checked style="margin-right: 12px; margin-top: 3px; accent-color: #4CAF50;">
                        <div>
                            <strong style="display: block; margin-bottom: 4px;">${escapeHtml(fileLabel)}</strong>
                            <span style="font-size: 12px; color: #666;">${escapeHtml(fileDescription)}</span>
                        </div>
                    </label>
                    <label class="save-option-label" style="display: flex; align-items: flex-start; padding: 12px; margin-bottom: 10px; background: #f5f5f5; border-radius: 8px; cursor: pointer; border: 2px solid transparent;">
                        <input type="radio" name="loadSource" value="vfs" style="margin-right: 12px; margin-top: 3px; accent-color: #4CAF50;">
                        <div>
                            <strong style="display: block; margin-bottom: 4px;">${escapeHtml(vfsLabel)}</strong>
                            <span style="font-size: 12px; color: #666;">${escapeHtml(vfsDescription)}</span>
                        </div>
                    </label>
                    <label class="save-option-label" style="display: ${serverDisplay}; align-items: flex-start; padding: 12px; margin-bottom: 10px; background: #f5f5f5; border-radius: 8px; cursor: pointer; border: 2px solid transparent;">
                        <input type="radio" name="loadSource" value="server" style="margin-right: 12px; margin-top: 3px; accent-color: #4CAF50;">
                        <div>
                            <strong style="display: block; margin-bottom: 4px;">${escapeHtml(serverLabel)}</strong>
                            <span style="font-size: 12px; color: #666;">${escapeHtml(serverDescription)}</span>
                        </div>
                    </label>
                </div>
                <label class="dont-ask-label" style="display: ${forcePrompt ? 'none' : 'flex'}; align-items: center; padding: 10px; background: #e8f5e9; border-radius: 6px; cursor: pointer; font-size: 13px;">
                    <input type="checkbox" class="load-source-remember" style="margin-right: 10px; accent-color: #4CAF50;">
                    <span>Remember my choice</span>
                </label>
            </div>
            <div class="custom-dialog-footer"></div>
        `;

        overlay.appendChild(dialog);
        const footer = dialog.querySelector('.custom-dialog-footer');

        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        footer.appendChild(cancelBtn);

        const continueBtn = document.createElement('button');
        continueBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        continueBtn.textContent = 'Continue';
        footer.appendChild(continueBtn);

        document.body.appendChild(overlay);
        currentDialog = overlay;

        const doCancel = () => { closeDialog(); resolve({ source: null }); };
        const doConfirm = () => {
            const src = dialog.querySelector('input[name="loadSource"]:checked').value;
            const rememberEl = dialog.querySelector('.load-source-remember');
            const remember = !!(rememberEl && rememberEl.checked);
            if (!forcePrompt && remember) appStorage.setItem('coc_load_source', storageChoiceToLegacyId(src, 'open'));
            closeDialog();
            resolve({
                source: storageChoiceToLegacyId(src, 'open'),
                mount: src === 'vfs' ? 'home' : (src === 'server' ? 'server' : 'device'),
                displayPath: src === 'vfs' ? 'home:/' : (src === 'server' ? 'server:/' : 'This Device')
            });
        };

        cancelBtn.onclick = doCancel;
        continueBtn.onclick = doConfirm;
        setTimeout(() => continueBtn.focus(), 50);

        const handleKeydown = (e) => {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doCancel(); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doConfirm(); }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); doCancel(); } });
    });
}

// ===== SERVER FILE BROWSER (shared core) =====

function formatFileSize(bytes) {
    if (!bytes || bytes === 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function formatFileDate(isoString) {
    if (!isoString) return '';
    const d = new Date(isoString);
    return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

async function brCompress(text) {
    if (typeof window.brotliReady !== 'undefined') await window.brotliReady;
    if (typeof window.brotliCompress !== 'function' || !window.brotliAvailable()) {
        throw new Error('Brotli compression not available');
    }
    const encoder = new TextEncoder();
    const compressed = window.brotliCompress(encoder.encode(text));
    let binary = '';
    for (let i = 0; i < compressed.length; i++) binary += String.fromCharCode(compressed[i]);
    return btoa(binary);
}

function normalizeBase64Input(base64) {
    const raw = (base64 || '').toString().trim();
    if (!raw) return '';
    if (/^data:/i.test(raw)) {
        const comma = raw.indexOf(',');
        return comma >= 0 ? raw.substring(comma + 1).trim() : '';
    }
    return raw;
}

function base64ToUint8Array(base64) {
    const compact = normalizeBase64Input(base64).replace(/\s+/g, '');
    if (!compact) return new Uint8Array(0);
    const padLen = (4 - (compact.length % 4)) % 4;
    const padded = compact + '='.repeat(padLen);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function uint8ArrayToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const sub = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode.apply(null, sub);
    }
    return btoa(binary);
}

async function brCompressBytesToBase64(bytes) {
    if (typeof window.brotliReady !== 'undefined') await window.brotliReady;
    if (typeof window.brotliCompress !== 'function' || !window.brotliAvailable()) {
        throw new Error('Brotli compression not available');
    }
    const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(0);
    const compressed = window.brotliCompress(source);
    return uint8ArrayToBase64(compressed);
}

function isAlreadyCompressedImageFilename(filename) {
    const name = (filename || '').toString().toLowerCase().trim();
    if (!name) return false;
    const ext = ((name.split('.').pop() || '').toLowerCase());
    return ext === 'jpg' ||
        ext === 'jpeg' ||
        ext === 'jpe' ||
        ext === 'png' ||
        ext === 'gif' ||
        ext === 'webp' ||
        ext === 'avif' ||
        ext === 'heif' ||
        ext === 'heic' ||
        ext === 'jxl';
}

async function brDecompress(base64) {
    if (typeof window.brotliReady !== 'undefined') await window.brotliReady;
    if (typeof window.brotliDecompress !== 'function' || !window.brotliAvailable()) {
        throw new Error('Brotli decompression not available');
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const decompressed = window.brotliDecompress(bytes);
    const decoder = new TextDecoder();
    return decoder.decode(decompressed);
}

const RECENT_DOCUMENTS_STORAGE_KEY = 'coc_recent_documents_v2';
const RECENT_SERVER_DOCUMENTS_LEGACY_STORAGE_KEY = 'coc_recent_server_documents_v1';
const RECENT_SERVER_DOCUMENTS_LIMIT = 20;
const STORAGE_TEXT_OPEN_MAX_BYTES = 16 * 1024 * 1024;
const STORAGE_BINARY_OPEN_MAX_BYTES = 128 * 1024 * 1024;

function formatStorageSize(bytes) {
    var value = Math.max(0, Number(bytes) || 0);
    var units = ['B', 'KB', 'MB', 'GB'];
    var index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    return (index === 0 ? String(Math.round(value)) : value.toFixed(value >= 10 ? 0 : 1)) + ' ' + units[index];
}

function getStorageTextOpenLimitBytes(options) {
    var requested = Number(options && options.maxTextBytes || 0) || 0;
    return requested > 0 ? requested : STORAGE_TEXT_OPEN_MAX_BYTES;
}

function getStorageBinaryOpenLimitBytes(options) {
    var requested = Number(options && options.maxBinaryBytes || 0) || 0;
    return requested > 0 ? requested : STORAGE_BINARY_OPEN_MAX_BYTES;
}

function assertStorageTextOpenWithinLimit(size, filename, options) {
    var byteLength = Number(size || 0) || 0;
    if (byteLength <= 0) return;
    var isBinaryOpen = !!(options && (options.binary || options.rawBinary));
    var limit = isBinaryOpen ? getStorageBinaryOpenLimitBytes(options) : getStorageTextOpenLimitBytes(options);
    if (byteLength > limit) {
        throw new Error(
            isBinaryOpen
                ? ('File is too large to load into app memory directly (' + formatStorageSize(byteLength) + '), even from Home. Use a path-based open, copy, or download workflow instead.')
                : ('File is too large to load into memory as text (' + formatStorageSize(byteLength) + '). Use a path-based open, copy, or download workflow instead.')
        );
    }
}

function shouldReturnStorageReference(options) {
    return !!(options && (options.referenceOnly || options.loadContent === false));
}

function shouldReturnStorageReferenceOnLimit(options) {
    return !!(options && (options.allowReferenceFallback || shouldReturnStorageReference(options)));
}

function logMediaStorageDiagnostic(options, message, details) {
    var appId = String(options && (options.recentApp || options.app) || '').trim().toLowerCase();
    if (appId !== 'media') return;
    try {
        if (window.activityLog && typeof window.activityLog.log === 'function') {
            window.activityLog.log('media-player', 'storage:' + message, details || {});
        }
    } catch (_err) {
        // Ignore logging failures.
    }
}

function buildStorageReferenceOpenPayload(filename, fullPath, source, metadata, extra) {
    var meta = metadata || {};
    return Object.assign({
        loaded: true,
        referenceOnly: true,
        content: null,
        blob: null,
        filename: String(filename || meta.name || '').trim() || null,
        path: fullPath || '',
        mimeType: String(meta.mimeType || '').trim() || '',
        size: Number(meta.size || 0) || 0
    }, extra || {});
}

function isStorageBinaryOpen(options) {
    return !!(options && (options.binary || options.rawBinary));
}

function getStorageDirectServerOpenUrl(fullPath, options) {
    if (!fullPath || !window.serverFiles || typeof window.serverFiles.getDownloadUrl !== 'function') return '';
    return window.serverFiles.getDownloadUrl(fullPath, {
        raw: true,
        decompress: !!(options && options.decompress)
    });
}

function getStorageDirectHomeOpenUrl(fullPath) {
    if (window.virtualFS && typeof window.virtualFS.getDirectUrl === 'function') {
        try {
            var directUrl = window.virtualFS.getDirectUrl(fullPath);
            if (directUrl) return directUrl;
        } catch (_directErr) {
            // Fall back to path-based URL construction below.
        }
    }
    var normalized = String(fullPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    var match = normalized.match(/^home\/([^/]+)\/(.+)$/i);
    if (!match) return '';
    var owner = String(match[1] || '').trim();
    var relPath = String(match[2] || '').replace(/^\/+/, '').trim();
    if (!owner || !relPath) return '';
    var encodedRel = relPath.split('/').filter(Boolean).map(function (segment) {
        return encodeURIComponent(segment);
    }).join('/');
    if (!encodedRel) return '';
    try {
        return new URL('_homeu/' + encodeURIComponent(owner) + '/' + encodedRel, location.href).pathname;
    } catch (_err) {
        return '/_homeu/' + encodeURIComponent(owner) + '/' + encodedRel;
    }
}

async function hydrateVfsOpenEntryMetadata(fullPath, selectedEntry) {
    var entry = selectedEntry || null;
    if (!window.virtualFS || typeof window.virtualFS.getMetadata !== 'function') {
        return entry;
    }
    var needsRefresh = !entry;
    if (!needsRefresh && entry && !entry.isDir) {
        var entrySize = Number(entry.size || 0) || 0;
        var entryMime = String(entry.mimeType || '').trim();
        needsRefresh = entrySize <= 0 || !entryMime;
    }
    if (!needsRefresh) return entry;
    try {
        var hydrated = await window.virtualFS.getMetadata(fullPath);
        return hydrated || entry;
    } catch (_metaErr) {
        return entry;
    }
}

async function buildAutomaticStorageLargeOpenPayload(filename, fullPath, source, metadata, options, warning) {
    var extra = {
        tooLarge: true,
        warning: warning || ''
    };
    if (source === 'vfs' && isStorageBinaryOpen(options) && window.virtualFS && typeof window.virtualFS.readBlob === 'function') {
        var directHomeUrl = getStorageDirectHomeOpenUrl(fullPath);
        if (directHomeUrl) {
            extra.url = directHomeUrl;
            extra.referenceOnly = false;
        } else {
            try {
                var blobResult = await window.virtualFS.readBlob(fullPath);
                if (blobResult && blobResult.blob instanceof Blob) {
                    extra.blob = blobResult.blob;
                    extra.referenceOnly = false;
                }
            } catch (_err) {
                // Fall back to reference payload if blob open is unavailable.
            }
        }
    } else if (source === 'server' && isStorageBinaryOpen(options)) {
        var directUrl = getStorageDirectServerOpenUrl(fullPath, options);
        if (directUrl) {
            extra.url = directUrl;
            extra.referenceOnly = false;
        }
    }
    return buildStorageReferenceOpenPayload(filename, fullPath, source, metadata, extra);
}

async function buildAutomaticStorageBinaryReferencePayload(filename, fullPath, source, metadata, options) {
    var extra = {};
    if (source === 'vfs' && isStorageBinaryOpen(options)) {
        var directHomeUrl = getStorageDirectHomeOpenUrl(fullPath);
        if (directHomeUrl) {
            extra.url = directHomeUrl;
        } else if (window.virtualFS && typeof window.virtualFS.readBlob === 'function') {
            try {
                var blobResult = await window.virtualFS.readBlob(fullPath);
                if (blobResult && blobResult.blob instanceof Blob) {
                    extra.blob = blobResult.blob;
                }
            } catch (_blobErr) {
                // Fall back to plain reference payload.
            }
        }
    } else if (source === 'server' && isStorageBinaryOpen(options)) {
        var directServerUrl = getStorageDirectServerOpenUrl(fullPath, options);
        if (directServerUrl) {
            extra.url = directServerUrl;
        }
    }
    return buildStorageReferenceOpenPayload(filename, fullPath, source, metadata, extra);
}

async function decodeVfsOpenContent(content, filename, options) {
    if (options && (options.binary || options.rawBinary)) return content;
    var lowerName = String(filename || '').toLowerCase();
    if (typeof content === 'string') return content;
    var bytes = null;
    if (content instanceof ArrayBuffer) {
        bytes = new Uint8Array(content);
    } else if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(content)) {
        bytes = new Uint8Array(content.buffer, content.byteOffset || 0, content.byteLength || 0);
    }
    if (!bytes) return String(content == null ? '' : content);
    if (/\.br$/i.test(lowerName)) {
        return brDecompress(uint8ArrayToBase64(bytes));
    }
    return new TextDecoder('utf-8').decode(bytes);
}

function normalizeRecentServerPath(path) {
    if (!path) return '';
    return String(path)
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/\/{2,}/g, '/')
        .replace(/\/+$/, '');
}

function canonicalizeRecentDocumentReference(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const storagePaths = getStoragePathFacade();
    const rawCanonical = String(entry.canonicalPath || entry.displayPath || '').trim();
    if (rawCanonical && storagePaths && typeof storagePaths.resolve === 'function') {
        const resolved = storagePaths.resolve(rawCanonical, { allowHidden: true });
        if (resolved && resolved.backend && typeof resolved.backendPath === 'string') {
            return {
                canonicalPath: resolved.canonicalPath || rawCanonical,
                backend: resolved.backend,
                backendPath: resolved.backendPath,
                displayPath: resolved.displayPath || resolved.canonicalPath || rawCanonical
            };
        }
        const parsed = storagePaths.parse(rawCanonical, { allowHidden: true });
        if (parsed) {
            return {
                canonicalPath: parsed.canonicalPath || rawCanonical,
                backend: parsed.backend || '',
                backendPath: '',
                displayPath: parsed.canonicalPath || rawCanonical
            };
        }
    }

    const backend = String(entry.backend || 'server').toLowerCase().trim() === 'vfs' ? 'vfs' : 'server';
    const rawPath = normalizeRecentServerPath(entry.backendPath || entry.path || '');
    if (!rawPath) return null;

    const canonicalPath = storagePaths && typeof storagePaths.canonicalizeBackendPath === 'function'
        ? storagePaths.canonicalizeBackendPath(backend, rawPath)
        : ((backend === 'vfs' ? 'home' : 'server') + ':/' + rawPath);
    if (!canonicalPath) return null;

    return {
        canonicalPath: canonicalPath,
        backend: backend,
        backendPath: rawPath,
        displayPath: canonicalPath
    };
}

function normalizeRecentDocumentEntry(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const reference = canonicalizeRecentDocumentReference(entry);
    if (!reference || !reference.canonicalPath) return null;

    const backendPath = normalizeRecentServerPath(reference.backendPath || '');
    const fileName = String(entry.fileName || '').trim() || (backendPath.split('/').pop() || reference.canonicalPath.split('/').pop() || reference.canonicalPath);
    const timestamp = Number(entry.timestamp) || Date.now();
    const action = entry.action === 'save' ? 'save' : 'open';
    const app = typeof entry.app === 'string' ? entry.app : '';
    const source = typeof entry.source === 'string' ? entry.source : '';

    return {
        canonicalPath: reference.canonicalPath,
        backend: reference.backend || '',
        backendPath: backendPath,
        path: backendPath,
        displayPath: reference.displayPath || reference.canonicalPath,
        fileName: fileName,
        action: action,
        app: app,
        source: source,
        timestamp: timestamp
    };
}

function readRecentDocumentsStorageItems(raw) {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .map(normalizeRecentDocumentEntry)
            .filter(Boolean)
            .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
            .slice(0, RECENT_SERVER_DOCUMENTS_LIMIT);
    } catch (e) {
        return [];
    }
}

function serializeRecentDocumentEntry(item) {
    if (!item || typeof item !== 'object') return null;
    if (!item.canonicalPath) return null;
    return {
        canonicalPath: String(item.canonicalPath || '').trim(),
        backend: String(item.backend || '').trim(),
        fileName: String(item.fileName || '').trim(),
        action: item.action === 'save' ? 'save' : 'open',
        app: typeof item.app === 'string' ? item.app : '',
        source: typeof item.source === 'string' ? item.source : '',
        timestamp: Number(item.timestamp) || Date.now()
    };
}

function notifyRecentDocumentsChanged(items) {
    try {
        window.dispatchEvent(new CustomEvent('recentDocumentsChanged', {
            detail: { items: items }
        }));
    } catch (e) {
        // Ignore event errors.
    }
}

function readRecentDocuments() {
    const primary = readRecentDocumentsStorageItems(appStorage.getItem(RECENT_DOCUMENTS_STORAGE_KEY));
    if (primary.length) {
        return primary;
    }

    const legacy = readRecentDocumentsStorageItems(appStorage.getItem(RECENT_SERVER_DOCUMENTS_LEGACY_STORAGE_KEY));
    if (legacy.length) {
        writeRecentDocuments(legacy);
    }
    return legacy;
}

function readRecentServerDocuments() {
    return readRecentDocuments().filter(item => item && item.backend === 'server');
}

function writeRecentDocuments(items) {
    try {
        const serialized = (Array.isArray(items) ? items : [])
            .map(serializeRecentDocumentEntry)
            .filter(Boolean)
            .slice(0, RECENT_SERVER_DOCUMENTS_LIMIT);
        appStorage.setItem(RECENT_DOCUMENTS_STORAGE_KEY, JSON.stringify(serialized));
    } catch (e) {
        // Ignore storage errors.
    }
}

function writeRecentServerDocuments(items) {
    writeRecentDocuments((Array.isArray(items) ? items : []).filter(item => item && item.backend === 'server'));
}

function normalizeRecentDocumentReferenceInput(reference, meta) {
    if (reference && typeof reference === 'object') return reference;

    const trimmed = String(reference || '').trim();
    if (!trimmed) return null;

    const storagePaths = getStoragePathFacade();
    if (storagePaths && typeof storagePaths.parse === 'function' && trimmed.indexOf(':/') !== -1) {
        const parsed = storagePaths.parse(trimmed, { allowHidden: true });
        if (parsed && parsed.canonicalPath) {
            return {
                canonicalPath: parsed.canonicalPath,
                backend: parsed.backend || '',
                path: parsed.backendPath || ''
            };
        }
    }

    const requestedBackend = String((meta && meta.backend) || 'server').toLowerCase().trim();
    const backend = requestedBackend === 'vfs' ? 'vfs' : 'server';
    return {
        backend: backend,
        path: normalizeRecentServerPath(trimmed)
    };
}

function recordRecentDocument(reference, meta) {
    meta = meta || {};

    const normalizedReference = canonicalizeRecentDocumentReference(
        normalizeRecentDocumentReferenceInput(reference, meta)
    );
    if (!normalizedReference || !normalizedReference.canonicalPath) return null;

    const existing = readRecentDocuments();
    const previous = existing.find(item =>
        item.canonicalPath === normalizedReference.canonicalPath ||
        (
            normalizedReference.backendPath &&
            item.backend === normalizedReference.backend &&
            item.path === normalizedReference.backendPath
        )
    );
    const app = (typeof meta.app === 'string' && meta.app) ||
        (typeof meta.recentApp === 'string' && meta.recentApp) ||
        (previous && previous.app) ||
        '';
    const action = meta.action === 'save' ? 'save' : 'open';
    const source = typeof meta.source === 'string' ? meta.source : '';

    const nextEntry = normalizeRecentDocumentEntry({
        canonicalPath: normalizedReference.canonicalPath,
        backend: normalizedReference.backend || '',
        path: normalizedReference.backendPath || '',
        action: action,
        app: app,
        source: source,
        timestamp: Date.now()
    });
    if (!nextEntry) return null;

    const next = [nextEntry].concat(existing.filter(item => item.canonicalPath !== normalizedReference.canonicalPath))
        .slice(0, RECENT_SERVER_DOCUMENTS_LIMIT);
    writeRecentDocuments(next);
    notifyRecentDocumentsChanged(next);
    return nextEntry;
}

function recordRecentServerDocument(path, meta) {
    return recordRecentDocument({ backend: 'server', path: path }, meta);
}

function removeRecentDocument(reference, meta) {
    const normalizedReference = canonicalizeRecentDocumentReference(
        normalizeRecentDocumentReferenceInput(reference, meta)
    );
    if (!normalizedReference || !normalizedReference.canonicalPath) return;

    const existing = readRecentDocuments();
    const next = existing.filter(item => item.canonicalPath !== normalizedReference.canonicalPath);
    writeRecentDocuments(next);
    notifyRecentDocumentsChanged(next);
}

function removeRecentServerDocument(path) {
    removeRecentDocument({ backend: 'server', path: path });
}

function getRecentDocuments() {
    return readRecentDocuments();
}

function getRecentServerDocuments() {
    return readRecentServerDocuments();
}

function getStoragePathFacade() {
    if (!window.storagePaths || typeof window.storagePaths.resolve !== 'function') return null;
    return window.storagePaths;
}

function getStorageLocationMetadata(backend, backendPath) {
    var kind = String(backend || '').toLowerCase().trim();
    var rawPath = (backendPath == null) ? '' : String(backendPath);
    var storagePaths = getStoragePathFacade();
    var fallbackMount = kind === 'vfs' ? 'vfs' : (kind === 'server' ? 'server' : '');
    var fallbackDisplay = fallbackMount ? (fallbackMount + ':/' + rawPath.replace(/^\/+/, '')) : rawPath;
    if (!storagePaths || typeof storagePaths.canonicalizeBackendPath !== 'function') {
        return {
            mount: fallbackMount,
            mountPath: rawPath ? ('/' + rawPath.replace(/^\/+/, '')) : '/',
            relativePath: rawPath.replace(/^\/+/, ''),
            displayPath: fallbackDisplay,
            canonicalPath: fallbackDisplay,
            backend: kind,
            backendPath: rawPath
        };
    }

    var canonicalPath = storagePaths.canonicalizeBackendPath(kind, rawPath);
    if (!canonicalPath) {
        return {
            mount: fallbackMount,
            mountPath: rawPath ? ('/' + rawPath.replace(/^\/+/, '')) : '/',
            relativePath: rawPath.replace(/^\/+/, ''),
            displayPath: fallbackDisplay,
            canonicalPath: fallbackDisplay,
            backend: kind,
            backendPath: rawPath
        };
    }

    var resolved = storagePaths.resolve(canonicalPath);
    if (!resolved) {
        return {
            mount: fallbackMount,
            mountPath: rawPath ? ('/' + rawPath.replace(/^\/+/, '')) : '/',
            relativePath: rawPath.replace(/^\/+/, ''),
            displayPath: canonicalPath,
            canonicalPath: canonicalPath,
            backend: kind,
            backendPath: rawPath
        };
    }

    return {
        mount: resolved.mountId || fallbackMount,
        mountPath: resolved.relativePath ? ('/' + resolved.relativePath) : '/',
        relativePath: resolved.relativePath || '',
        displayPath: resolved.displayPath || resolved.canonicalPath || canonicalPath,
        canonicalPath: resolved.canonicalPath || canonicalPath,
        backend: resolved.backend || kind,
        backendPath: resolved.backendPath || rawPath
    };
}

function withStorageLocationMetadata(result, backend, backendPath) {
    if (!result || typeof result !== 'object') return result;
    return Object.assign({}, result, getStorageLocationMetadata(backend, backendPath));
}

function normalizeStorageChoiceId(value) {
    var choice = String(value || '').toLowerCase().trim();
    if (!choice) return '';
    if (choice === 'vfs') return 'home';
    return choice;
}

function storageChoiceToLegacyId(value, mode) {
    var choice = String(value || '').toLowerCase().trim();
    if (!choice) return '';
    if (choice === 'home') return 'vfs';
    if (choice === 'file' && mode === 'save') return 'download';
    return choice;
}

function showStorageChoiceDialog(options) {
    options = options || {};
    var mode = String(options.mode || 'open').toLowerCase();
    var title = String(options.title || (mode === 'save' ? 'Save' : (mode === 'directory' ? 'Select Folder' : 'Open'))).trim();
    var message = String(options.message || (mode === 'save'
        ? 'Choose where to save this item.'
        : (mode === 'directory' ? 'Choose where to browse for a folder.' : 'Choose where to open from.'))).trim();
    var choices = Array.isArray(options.choices) ? options.choices.filter(Boolean) : [];

    return new Promise(function(resolve) {
        if (!choices.length) {
            resolve({ choice: null });
            return;
        }
        if (choices.length === 1) {
            resolve({ choice: choices[0].id });
            return;
        }

        if (currentDialog) currentDialog.remove();

        var overlay = document.createElement('div');
        overlay.className = 'custom-dialog-overlay';

        var dialog = document.createElement('div');
        dialog.className = 'custom-dialog';

        var bodyHtml = '<p class="custom-dialog-message">' + escapeHtml(message) + '</p><div style="margin: 15px 0;">';
        for (var i = 0; i < choices.length; i++) {
            var choice = choices[i];
            var checked = i === 0 ? ' checked' : '';
            bodyHtml += '<label class="save-option-label" style="display:flex;align-items:flex-start;padding:12px;margin-bottom:10px;background:#f5f5f5;border-radius:8px;cursor:pointer;border:2px solid transparent;">' +
                '<input type="radio" name="storageChoice" value="' + escapeHtml(choice.id) + '"' + checked + ' style="margin-right:12px;margin-top:3px;accent-color:#4CAF50;">' +
                '<div>' +
                    '<strong style="display:block;margin-bottom:4px;">' + escapeHtml(choice.label || choice.id) + '</strong>' +
                    '<span style="font-size:12px;color:#666;">' + escapeHtml(choice.description || '') + '</span>' +
                '</div>' +
            '</label>';
        }
        bodyHtml += '</div>';

        dialog.innerHTML =
            '<div class="custom-dialog-header info">' +
                '<span class="dialog-icon">\uD83D\uDCC2</span>' +
                '<h3>' + escapeHtml(title) + '</h3>' +
            '</div>' +
            '<div class="custom-dialog-body">' + bodyHtml + '</div>' +
            '<div class="custom-dialog-footer"></div>';

        overlay.appendChild(dialog);
        var footer = dialog.querySelector('.custom-dialog-footer');
        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        footer.appendChild(cancelBtn);

        var continueBtn = document.createElement('button');
        continueBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        continueBtn.textContent = 'Continue';
        footer.appendChild(continueBtn);

        document.body.appendChild(overlay);
        currentDialog = overlay;
        var header = dialog.querySelector('.custom-dialog-header');
        if (header) makeDialogDraggable(header, dialog);

        var doCancel = function() {
            closeDialog();
            resolve({ choice: null });
        };
        var doConfirm = function() {
            var checkedEl = dialog.querySelector('input[name="storageChoice"]:checked');
            var choiceId = checkedEl ? checkedEl.value : null;
            var immediateResult = null;
            if (typeof options.immediateChoiceHandler === 'function') {
                immediateResult = options.immediateChoiceHandler(choiceId);
            }
            closeDialog();
            if (immediateResult && typeof immediateResult.then === 'function') {
                immediateResult.then(function(value) {
                    resolve({ choice: choiceId, immediateResult: value });
                }).catch(function(error) {
                    resolve({ choice: choiceId, immediateError: error });
                });
                return;
            }
            resolve({ choice: choiceId, immediateResult: immediateResult });
        };

        cancelBtn.onclick = doCancel;
        continueBtn.onclick = doConfirm;
        setTimeout(function() { continueBtn.focus(); }, 50);

        var handleKeydown = function(e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                doCancel();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                document.removeEventListener('keydown', handleKeydown);
                doConfirm();
            }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) {
                document.removeEventListener('keydown', handleKeydown);
                doCancel();
            }
        });
    });
}
window.showStorageChoiceDialog = showStorageChoiceDialog;

function createStorageOpenResultFromFile(result) {
    if (!result) return { selected: false, loaded: false, source: null };
    return {
        selected: true,
        loaded: true,
        source: 'file',
        backend: 'file',
        mount: '',
        mountPath: '',
        relativePath: '',
        backendPath: '',
        displayPath: result.filename || '',
        canonicalPath: '',
        filename: result.filename || null,
        blob: Object.prototype.hasOwnProperty.call(result, 'blob') ? result.blob : null,
        content: Object.prototype.hasOwnProperty.call(result, 'content') ? result.content : null,
        mimeType: result.mimeType || '',
        size: Number(result.size) || 0,
        files: Array.isArray(result.files) ? result.files : undefined
    };
}

function createStorageSaveResultFromDownload(defaultFilename, downloadResult) {
    if (!downloadResult || !downloadResult.saved) {
        return { selected: false, saved: false, destination: null };
    }
    var filename = downloadResult.name || defaultFilename || '';
    return {
        selected: true,
        saved: true,
        destination: 'download',
        backend: 'file',
        mount: '',
        mountPath: '',
        relativePath: '',
        backendPath: '',
        displayPath: filename,
        canonicalPath: '',
        filename: filename
    };
}

async function createBlobForStorageSave(content, options) {
    options = options || {};
    var mimeType = options.mimeType || 'application/octet-stream';
    if (typeof Blob !== 'undefined' && content instanceof Blob) {
        return content;
    }
    if (content instanceof ArrayBuffer) {
        return new Blob([content], { type: mimeType });
    }
    if (content instanceof Uint8Array) {
        return new Blob([content], { type: mimeType });
    }
    if (options.rawBinary && typeof Blob !== 'undefined' && content && typeof content.arrayBuffer === 'function') {
        return new Blob([await content.arrayBuffer()], { type: mimeType });
    }
    if (options.rawBase64 && typeof content === 'string') {
        return new Blob([base64ToUint8Array(content)], { type: mimeType });
    }
    if (typeof content === 'string') {
        return new Blob([content], { type: options.rawText ? (mimeType || 'text/plain') : mimeType });
    }
    if (content == null) {
        return new Blob([''], { type: mimeType });
    }
    return new Blob([JSON.stringify(content)], { type: options.rawText ? 'text/plain' : (mimeType || 'application/json') });
}

function createBlobForStorageSaveSync(content, options) {
    options = options || {};
    var mimeType = options.mimeType || 'application/octet-stream';
    if (typeof Blob !== 'undefined' && content instanceof Blob) {
        return content;
    }
    if (content instanceof ArrayBuffer) {
        return new Blob([content], { type: mimeType });
    }
    if (content instanceof Uint8Array) {
        return new Blob([content], { type: mimeType });
    }
    if (options.rawBinary && typeof Blob !== 'undefined' && content && typeof content.arrayBuffer === 'function') {
        return null;
    }
    if (options.rawBase64 && typeof content === 'string') {
        return new Blob([base64ToUint8Array(content)], { type: mimeType });
    }
    if (typeof content === 'string') {
        return new Blob([content], { type: options.rawText ? (mimeType || 'text/plain') : mimeType });
    }
    if (content == null) {
        return new Blob([''], { type: mimeType });
    }
    return new Blob([JSON.stringify(content)], { type: options.rawText ? 'text/plain' : (mimeType || 'application/json') });
}

function getVellumStorageMounts(options) {
    options = options || {};
    var requestedMount = normalizeStorageChoiceId(options.initialMountId || options.source || options.destination || options.choice);
    var scopedMount = requestedMount === 'home' || requestedMount === 'server' ? requestedMount : '';
    var useScopedStorageKey = !!scopedMount && typeof options.storageKey === 'string' && options.storageKey.trim();
    var mounts = [];

    if (options.allowHome !== false && (!scopedMount || scopedMount === 'home')) {
        mounts.push({
            id: 'home',
            label: String(options.homeMountLabel || 'Main'),
            icon: '\uD83D\uDCBE',
            backend: 'vfs',
            rootPath: getStorageMountRootPath('home'),
            storageKey: useScopedStorageKey && scopedMount === 'home' ? options.storageKey : String(options.homeStorageKey || 'coc_home_last_path'),
            defaultPath: typeof options.homeDefaultPath === 'string'
                ? options.homeDefaultPath
                : (scopedMount === 'home' && typeof options.defaultPath === 'string' ? options.defaultPath : ''),
            recentSourceOpen: 'home-open-dialog',
            recentSourceSave: 'home-save-dialog'
        });
    }

    if (options.allowServer !== false && (!scopedMount || scopedMount === 'server')) {
        mounts.push({
            id: 'server',
            label: String(options.serverMountLabel || 'Remote'),
            icon: '\uD83C\uDF10',
            backend: 'server',
            rootPath: getStorageMountRootPath('server'),
            storageKey: useScopedStorageKey && scopedMount === 'server' ? options.storageKey : String(options.serverStorageKey || 'coc_storage_server_last_path'),
            defaultPath: typeof options.serverDefaultPath === 'string'
                ? options.serverDefaultPath
                : (scopedMount === 'server' && typeof options.defaultPath === 'string' ? options.defaultPath : 'exports/general'),
            recentSourceOpen: 'server-open-dialog',
            recentSourceSave: 'server-save-dialog'
        });
    }

    return mounts;
}

function getVellumMountDisplayPath(mount, rawPath) {
    if (!mount) return '';
    var relativePath = getDialogPathRelativeToRoot(rawPath, mount.rootPath || '');
    return mount.label + ':/' + relativePath;
}

function cleanServerDialogEntries(raw) {
    return (Array.isArray(raw) ? raw : []).map(function(entry) {
        var next = Object.assign({}, entry);
        var name = String(next.name || '');
        while (name.startsWith('./')) name = name.slice(2);
        while (name.startsWith('../')) name = name.slice(3);
        next.name = name;
        return next;
    }).filter(function(entry) {
        var normalized = String(entry.name || '').replace(/\/$/g, '');
        return normalized !== '' && normalized !== '.' && normalized !== '..';
    });
}

function getServerDialogErrorMessage(err, mode) {
    if (!err || !err.message) return 'Error loading folder.';
    if (err.message === 'NOT_LOGGED_IN') {
        return mode === 'save'
            ? 'Not logged in. Please log in before saving to Remote.'
            : 'Not logged in. Please log in before browsing Remote.';
    }
    return 'Error: ' + err.message;
}

function formatStorageQuotaHtml(usage, quota) {
    var pct = quota > 0 ? (usage / quota * 100) : 0;
    var usedStr = formatFileSize(usage);
    var totalStr = formatFileSize(quota);
    var barClass = '';
    if (pct > 90) barClass = 'critical';
    else if (pct > 75) barClass = 'warning';
    return '<span>Storage: ' + usedStr + ' / ' + totalStr + ' used</span>' +
        '<div class="server-file-quota-bar">' +
            '<div class="server-file-quota-fill ' + barClass + '" style="width: ' + Math.min(pct, 100) + '%"></div>' +
        '</div>';
}

async function showStorageDialog(options) {
    options = options || {};
    var mode = String(options.mode || 'open').toLowerCase();
    if (mode !== 'open' && mode !== 'save' && mode !== 'directory') {
        throw new Error('Unsupported storage dialog mode: ' + mode);
    }

    var allowFile = mode === 'open' ? options.allowFile !== false : !!options.allowFile;
    var allowDownload = mode === 'save' ? options.allowDownload !== false : false;
    var allowHome = options.allowHome !== false;
    var allowServer = options.allowServer !== false;

    var choices = [];
    if (mode === 'open' && allowFile) {
        choices.push({
            id: 'file',
            label: '\uD83D\uDCE5 This Device',
            description: options.fileDescription || 'Open a file from your computer'
        });
    }
    if (mode === 'save' && allowDownload) {
        choices.push({
            id: 'download',
            label: '\uD83D\uDCE5 This Device',
            description: options.downloadDescription || 'Save to your computer'
        });
    }
    if (allowHome || allowServer) {
        choices.push({
            id: 'vellum',
            label: '\uD83D\uDCC1 Vellum Storage',
            description: options.vellumDescription || 'Browse mounted storage in Vellum OS'
        });
    }

    var selectedChoice = normalizeStorageChoiceId(options.source || options.destination || options.choice);
    var hasScopedMountSelection = selectedChoice === 'home' || selectedChoice === 'server';
    if (!selectedChoice && choices.length > 1) {
        var picked = await showStorageChoiceDialog({
            mode: mode,
            title: options.title,
            message: options.message,
            choices: choices,
            immediateChoiceHandler: mode === 'save'
                ? function(choiceId) {
                    var normalizedChoice = normalizeStorageChoiceId(choiceId);
                    if (normalizedChoice !== 'download') return null;
                    var syncBlob = createBlobForStorageSaveSync(options.content, options);
                    if (!syncBlob) return null;
                    return saveFileLocally(options.defaultFilename || 'download.bin', syncBlob, options.types, options.__saveDebugContext || null)
                        .then(function(downloadResult) {
                            return createStorageSaveResultFromDownload(options.defaultFilename, downloadResult);
                        });
                }
                : null
        });
        if (picked && picked.immediateError) throw picked.immediateError;
        if (picked && picked.immediateResult) {
            return picked.immediateResult;
        }
        selectedChoice = normalizeStorageChoiceId(picked && picked.choice);
    } else if (!selectedChoice && choices.length === 1) {
        selectedChoice = normalizeStorageChoiceId(choices[0].id);
    }
    if (!selectedChoice) {
        return mode === 'save'
            ? { selected: false, saved: false, destination: null }
            : (mode === 'directory'
                ? { selected: false, path: null }
                : { selected: false, loaded: false, source: null });
    }

    if (mode === 'open') {
        if (selectedChoice === 'file') {
            var fileOpenResult = await showFileUploadPicker({
                accept: options.accept,
                binary: !!options.binary,
                rawBinary: !!options.rawBinary,
                multiple: !!options.multiple
            });
            return createStorageOpenResultFromFile(fileOpenResult);
        }
        if (selectedChoice === 'vellum' || selectedChoice === 'home' || selectedChoice === 'server') {
            if (window.vellumStorageDialogs && typeof window.vellumStorageDialogs.show === 'function') {
                return window.vellumStorageDialogs.show(Object.assign({}, options, {
                    mode: 'open',
                    initialMountId: hasScopedMountSelection ? selectedChoice : '',
                    allowHome: allowHome,
                    allowServer: allowServer,
                    title: options.title || 'Open (Vellum Storage)'
                }));
            }
            selectedChoice = hasScopedMountSelection ? selectedChoice : (allowHome ? 'home' : 'server');
        }
    }

    if (mode === 'save') {
        pushSaveDebug('storage-choice', options.__saveDebugContext || null, {
            dest: selectedChoice
        });
        if (selectedChoice === 'download') {
            var blob = await createBlobForStorageSave(options.content, options);
            var downloadResult = await saveFileLocally(options.defaultFilename || 'download.bin', blob, options.types, options.__saveDebugContext || null);
            return createStorageSaveResultFromDownload(options.defaultFilename, downloadResult);
        }
        if (selectedChoice === 'vellum' || selectedChoice === 'home' || selectedChoice === 'server') {
            if (window.vellumStorageDialogs && typeof window.vellumStorageDialogs.show === 'function') {
                return window.vellumStorageDialogs.show(Object.assign({}, options, {
                    mode: 'save',
                    initialMountId: hasScopedMountSelection ? selectedChoice : '',
                    allowHome: allowHome,
                    allowServer: allowServer,
                    title: options.title || 'Save As (Vellum Storage)'
                }));
            }
            selectedChoice = hasScopedMountSelection ? selectedChoice : (allowHome ? 'home' : 'server');
        }
        if (selectedChoice === 'home') {
            var homeSaveResult = await showVfsSaveDialog(options.defaultFilename || '', options.content, Object.assign({}, options, {
                rootPath: getStorageMountRootPath('home'),
                locationScheme: 'home',
                storageKey: options.storageKey || 'coc_home_last_path',
                title: options.title || 'Save As (Home)'
            }));
            if (!homeSaveResult || !homeSaveResult.saved) return { selected: false, saved: false, destination: 'home' };
            return Object.assign({ selected: true, destination: 'home' }, homeSaveResult);
        }
        if (selectedChoice === 'server') {
            var serverSaveResult = await showServerSaveDialog(options.defaultFilename || '', options.content, Object.assign({}, options, {
                locationScheme: 'server',
                storageKey: options.storageKey || 'coc_storage_server_last_path',
                title: options.title || 'Save As (Server)'
            }));
            if (!serverSaveResult || !serverSaveResult.saved) return { selected: false, saved: false, destination: 'server' };
            return Object.assign({ selected: true, destination: 'server' }, serverSaveResult);
        }
    }

    if (mode === 'directory') {
        if (selectedChoice === 'vellum' || selectedChoice === 'home' || selectedChoice === 'server') {
            if (window.vellumStorageDialogs && typeof window.vellumStorageDialogs.show === 'function') {
                return window.vellumStorageDialogs.show(Object.assign({}, options, {
                    mode: 'directory',
                    initialMountId: hasScopedMountSelection ? selectedChoice : '',
                    allowHome: allowHome,
                    allowServer: allowServer,
                    title: options.title || 'Select Folder (Vellum Storage)'
                }));
            }
            selectedChoice = hasScopedMountSelection ? selectedChoice : (allowHome ? 'home' : 'server');
        }
        if (selectedChoice === 'home') {
            var homeDirResult = await showVfsDirectoryDialog(Object.assign({}, options, {
                rootPath: getStorageMountRootPath('home'),
                locationScheme: 'home',
                storageKey: options.storageKey || 'coc_home_last_path',
                title: options.title || 'Select Folder (Home)'
            }));
            if (!homeDirResult || !homeDirResult.selected) return { selected: false, path: null, source: 'home' };
            return Object.assign({ source: 'home' }, withStorageLocationMetadata(homeDirResult, 'vfs', homeDirResult.path || ''));
        }
        if (selectedChoice === 'server') {
            var serverDirResult = await showServerDirectoryDialog(Object.assign({}, options, {
                locationScheme: 'server',
                storageKey: options.storageKey || 'coc_storage_server_last_path',
                title: options.title || 'Select Folder (Server)'
            }));
            if (!serverDirResult || !serverDirResult.selected) return { selected: false, path: null, source: 'server' };
            return Object.assign({ source: 'server' }, withStorageLocationMetadata(serverDirResult, 'server', serverDirResult.path || ''));
        }
    }

    throw new Error('Unsupported storage selection: ' + selectedChoice);
}

function getStorageMountRootPath(mountId) {
    var storagePaths = getStoragePathFacade();
    if (!storagePaths) return '';
    var resolved = storagePaths.resolve(String(mountId || '') + ':/');
    return resolved && typeof resolved.backendPath === 'string' ? resolved.backendPath : '';
}

function clampDialogPathToRoot(rawPath, rootPath) {
    var normalizedRoot = normalizeStorageMountRelativePath(rootPath);
    if (normalizedRoot == null) normalizedRoot = '';
    var normalizedPath = normalizeStorageMountRelativePath(rawPath);
    if (normalizedPath == null) return normalizedRoot || '';
    if (!normalizedRoot) return normalizedPath || '';
    if (!normalizedPath) return normalizedRoot;
    if (normalizedPath === normalizedRoot || normalizedPath.indexOf(normalizedRoot + '/') === 0) {
        return normalizedPath;
    }
    return normalizedRoot;
}

function getDialogPathRelativeToRoot(rawPath, rootPath) {
    var normalizedRoot = normalizeStorageMountRelativePath(rootPath);
    if (normalizedRoot == null) normalizedRoot = '';
    var clampedPath = clampDialogPathToRoot(rawPath, normalizedRoot);
    if (!normalizedRoot) return clampedPath;
    if (!clampedPath || clampedPath === normalizedRoot) return '';
    return clampedPath.slice(normalizedRoot.length + 1);
}

/**
 * Create the shared file browser dialog structure.
 * @param {Object} opts - { mode: 'save'|'open', defaultFilename, onSave, onOpen }
 * @returns {{ overlay, dialog, navigateTo, filenameInput, destroy }}
 */
function createFileBrowser(opts) {
    const mode = opts.mode || 'save';
    const isSave = mode === 'save';
    const rootPath = normalizeStorageMountRelativePath(opts.rootPath);
    const storageKey = String(opts.storageKey || 'coc_server_last_save_path');
    const locationScheme = String(opts.locationScheme || 'server').toLowerCase();
    const defaultPath = typeof opts.defaultPath === 'string' ? opts.defaultPath : 'exports/general';
    const dialogTitle = String(opts.title || (isSave ? 'Save As' : 'Open'));

    let currentPath = clampDialogPathToRoot(appStorage.getItem(storageKey) || defaultPath, rootPath);
    let entries = [];
    const dirCache = {};
    let navigating = false;

    const overlay = document.createElement('div');
    overlay.className = 'custom-dialog-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'server-file-dialog';

    const toolbarExtra = isSave
        ? '<button class="server-file-btn-newdir" title="Create new folder">📁 New Folder</button>'
        : '';

    dialog.innerHTML = `
        <div class="server-file-titlebar">
            <span>${escapeHtml(dialogTitle)}</span>
            <button class="server-file-titlebar-close" title="Close">&times;</button>
        </div>
        <div class="server-file-location">
            <label>${isSave ? 'Save in:' : 'Look in:'}</label>
            <input type="text" class="server-file-location-path" value="" readonly>
        </div>
        <div class="server-file-toolbar">
            <button class="server-file-btn-up" title="Up one level">⬆ Up</button>
            ${toolbarExtra}
        </div>
        <div class="server-file-listing">
            <div class="server-file-header">
                <span class="server-file-col-icon"></span>
                <span class="server-file-col-name">Name</span>
                <span class="server-file-col-size">Size</span>
                <span class="server-file-col-date">Modified</span>
            </div>
            <div class="server-file-entries"></div>
        </div>
        <div class="server-file-name-row">
            <label>File name:</label>
            <input type="text" class="server-file-name-input" value="${opts.defaultFilename || ''}" placeholder="${isSave ? '' : 'Select a file...'}">
        </div>
        ${isSave && !opts.noCompress ? '<div class="server-file-compress-row"><label><input type="checkbox" class="server-file-compress-check" checked> Compress file (Brotli)</label></div>' : ''}
        <div class="server-file-buttons">
            <button class="server-file-btn server-file-btn-primary server-file-btn-action">${isSave ? 'Save' : 'Open'}</button>
            <button class="server-file-btn server-file-btn-cancel">Cancel</button>
        </div>
        ${isSave ? '<div class="server-file-quota"></div>' : ''}
    `;

    overlay.appendChild(dialog);
    var titlebar = dialog.querySelector('.server-file-titlebar');
    if (titlebar) makeDialogDraggable(titlebar, dialog);

    const locationInput = dialog.querySelector('.server-file-location-path');
    const entriesContainer = dialog.querySelector('.server-file-entries');
    const filenameInput = dialog.querySelector('.server-file-name-input');
    const actionBtn = dialog.querySelector('.server-file-btn-action');
    const cancelBtn = dialog.querySelector('.server-file-btn-cancel');
    const closeBtn = dialog.querySelector('.server-file-titlebar-close');
    const compressCheck = dialog.querySelector('.server-file-compress-check');
    const upBtn = dialog.querySelector('.server-file-btn-up');
    const newDirBtn = dialog.querySelector('.server-file-btn-newdir');
    const quotaDiv = dialog.querySelector('.server-file-quota');

    function renderEntries() {
        entriesContainer.innerHTML = '';

        // Sort: directories first, then alphabetically
        const sorted = [...entries].sort((a, b) => {
            const aDir = a.name.endsWith('/');
            const bDir = b.name.endsWith('/');
            if (aDir && !bDir) return -1;
            if (!aDir && bDir) return 1;
            return a.name.localeCompare(b.name);
        });

        sorted.forEach((entry) => {
            const row = document.createElement('div');
            row.className = 'server-file-row';

            const isDir = entry.name.endsWith('/');
            const displayName = isDir ? entry.name.slice(0, -1) : entry.name;
            const sizeStr = isDir ? '' : formatFileSize(entry.size);
            const dateStr = formatFileDate(entry.mtime);

            row.dataset.rawName = entry.name;
            row.innerHTML = '';
            const iconSpan = document.createElement('span');
            iconSpan.className = 'file-icon server-file-col-icon';
            iconSpan.textContent = isDir ? '\uD83D\uDCC1' : '\uD83D\uDCC4';
            const nameSpan = document.createElement('span');
            nameSpan.className = 'server-file-col-name';
            nameSpan.textContent = displayName;
            const sizeSpan = document.createElement('span');
            sizeSpan.className = 'server-file-col-size';
            sizeSpan.textContent = sizeStr;
            const dateSpan = document.createElement('span');
            dateSpan.className = 'server-file-col-date';
            dateSpan.textContent = dateStr;
            row.appendChild(iconSpan);
            row.appendChild(nameSpan);
            row.appendChild(sizeSpan);
            row.appendChild(dateSpan);

            row.addEventListener('click', () => {
                entriesContainer.querySelectorAll('.server-file-row').forEach(r => r.classList.remove('selected'));
                row.classList.add('selected');
                if (!isDir) {
                    filenameInput.value = displayName;
                }
            });

            row.addEventListener('dblclick', () => {
                if (isDir) {
                    const newPath = currentPath ? currentPath + '/' + displayName : displayName;
                    navigateTo(newPath);
                } else if (!isSave) {
                    // Double-click file in open mode = open immediately
                    filenameInput.value = displayName;
                    actionBtn.click();
                }
            });

            entriesContainer.appendChild(row);
        });
    }

    function cleanEntries(raw) {
        return raw.map(e => {
            let name = e.name;
            // Strip leading ./ or ../ prefixes repeatedly
            while (name.startsWith('./')) name = name.slice(2);
            while (name.startsWith('../')) name = name.slice(3);
            return name !== e.name ? { ...e, name: name } : e;
        }).filter(e => {
            const n = e.name.replace(/\/$/g, '');
            return n !== '' && n !== '.' && n !== '..';
        });
    }

    async function navigateTo(dirPath) {
        if (navigating) return;
        navigating = true;
        var targetPath = clampDialogPathToRoot(dirPath, rootPath);
        currentPath = targetPath;
        var displayPath = getDialogPathRelativeToRoot(currentPath, rootPath);
        locationInput.value = locationScheme + ':/' + displayPath;

        try {
            if (dirCache[targetPath]) {
                entries = dirCache[targetPath];
                renderEntries();
                navigating = false;
                return;
            }

            entriesContainer.innerHTML = '<div class="server-file-loading">Loading...</div>';
            const raw = await window.serverFiles.listDir(targetPath);
            entries = cleanEntries(raw);
            dirCache[targetPath] = entries;
            renderEntries();
        } catch (err) {
            if (err.message === 'NOT_LOGGED_IN') {
                entriesContainer.innerHTML = '<div class="server-file-error">Not logged in. Please log in first.</div>';
            } else if (err.message === 'DIR_NOT_FOUND') {
                try {
                    await window.serverFiles.mkdir(targetPath);
                    const raw = await window.serverFiles.listDir(targetPath);
                    entries = cleanEntries(raw);
                    dirCache[targetPath] = entries;
                    renderEntries();
                } catch (mkErr) {
                    entriesContainer.innerHTML = '<div class="server-file-error">Could not create directory.</div>';
                }
            } else {
                entriesContainer.innerHTML = `<div class="server-file-error">Error: ${err.message}</div>`;
            }
        }
        navigating = false;
    }

    // Up button
    upBtn.addEventListener('click', () => {
        if (!currentPath || currentPath === '' || currentPath === rootPath) return;
        const parts = currentPath.split('/').filter(Boolean);
        parts.pop();
        navigateTo(clampDialogPathToRoot(parts.join('/'), rootPath));
    });

    // New Folder (inline input)
    if (newDirBtn) {
        newDirBtn.addEventListener('click', () => {
            // Check if inline input already exists
            const existing = dialog.querySelector('.server-file-newdir-inline');
            if (existing) { existing.querySelector('input').focus(); return; }

            const toolbar = dialog.querySelector('.server-file-toolbar');
            const wrapper = document.createElement('div');
            wrapper.className = 'server-file-newdir-inline';
            wrapper.innerHTML = '<input type="text" placeholder="Folder name..." autofocus><button>OK</button><button>✕</button>';
            toolbar.appendChild(wrapper);

            const input = wrapper.querySelector('input');
            const okBtn = wrapper.querySelectorAll('button')[0];
            const cancelNewDir = wrapper.querySelectorAll('button')[1];

            const doCreate = async () => {
                const folderName = input.value.trim();
                if (!folderName) { wrapper.remove(); return; }
                const newPath = currentPath ? currentPath + '/' + folderName : folderName;
                try {
                    await window.serverFiles.mkdir(newPath);
                    wrapper.remove();
                    delete dirCache[currentPath];
                    await navigateTo(currentPath);
                } catch (err) {
                    if (err.message === 'ALREADY_EXISTS') {
                        wrapper.remove();
                        navigateTo(newPath);
                    } else {
                        input.style.borderColor = '#f44336';
                    }
                }
            };

            okBtn.addEventListener('click', doCreate);
            cancelNewDir.addEventListener('click', () => wrapper.remove());
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.stopPropagation(); doCreate(); }
                else if (e.key === 'Escape') { e.stopPropagation(); wrapper.remove(); }
            });
            setTimeout(() => input.focus(), 50);
        });
    }

    // Load quota (save mode only)
    if (quotaDiv) {
        (async () => {
            try {
                const q = await window.serverFiles.checkQuota();
                const pct = q.quota > 0 ? (q.usage / q.quota * 100) : 0;
                const usedStr = formatFileSize(q.usage);
                const totalStr = formatFileSize(q.quota);
                let barClass = '';
                if (pct > 90) barClass = 'critical';
                else if (pct > 75) barClass = 'warning';
                quotaDiv.innerHTML = `
                    <span>Storage: ${usedStr} / ${totalStr} used</span>
                    <div class="server-file-quota-bar">
                        <div class="server-file-quota-fill ${barClass}" style="width: ${Math.min(pct, 100)}%"></div>
                    </div>
                `;
            } catch (err) {
                quotaDiv.textContent = '';
            }
        })();
    }

    return {
        overlay,
        dialog,
        navigateTo,
        filenameInput,
        actionBtn,
        cancelBtn,
        closeBtn,
        compressCheck,
        entries: () => entries,
        currentPath: () => currentPath,
        savePath: () => { appStorage.setItem(storageKey, currentPath); },
        initialPath: currentPath
    };
}

// ===== VFS FILE BROWSER (shared core for VFS dialogs) =====

function createVfsFileBrowser(opts) {
    var mode = opts.mode || 'save';
    var isSave = mode === 'save';
    var rootPath = normalizeStorageMountRelativePath(opts.rootPath);
    var storageKey = String(opts.storageKey || 'coc_vfs_last_save_path');
    var locationScheme = String(opts.locationScheme || 'vfs').toLowerCase();
    var defaultPath = (typeof opts.defaultPath === 'string') ? opts.defaultPath : '';
    var dialogTitle = String(opts.title || (isSave ? 'Save As (VFS)' : 'Open (VFS)'));

    var currentPath = clampDialogPathToRoot(appStorage.getItem(storageKey) || defaultPath, rootPath);
    var entries = [];
    var dirCache = {};
    var navigating = false;

    var overlay = document.createElement('div');
    overlay.className = 'custom-dialog-overlay';

    var dialog = document.createElement('div');
    dialog.className = 'server-file-dialog';

    var toolbarExtra = isSave
        ? '<button class="server-file-btn-newdir" title="Create new folder">\uD83D\uDCC1 New Folder</button>'
        : '';

    dialog.innerHTML = '<div class="server-file-titlebar">' +
            '<span>' + escapeHtml(dialogTitle) + '</span>' +
            '<button class="server-file-titlebar-close" title="Close">&times;</button>' +
        '</div>' +
        '<div class="server-file-location">' +
            '<label>' + (isSave ? 'Save in:' : 'Look in:') + '</label>' +
            '<input type="text" class="server-file-location-path" value="" readonly>' +
        '</div>' +
        '<div class="server-file-toolbar">' +
            '<button class="server-file-btn-up" title="Up one level">\u2B06 Up</button>' +
            toolbarExtra +
        '</div>' +
        '<div class="server-file-listing">' +
            '<div class="server-file-header">' +
                '<span class="server-file-col-icon"></span>' +
                '<span class="server-file-col-name">Name</span>' +
                '<span class="server-file-col-size">Size</span>' +
                '<span class="server-file-col-date">Modified</span>' +
            '</div>' +
            '<div class="server-file-entries"></div>' +
        '</div>' +
        '<div class="server-file-name-row">' +
            '<label>File name:</label>' +
            '<input type="text" class="server-file-name-input" value="' + (opts.defaultFilename || '') + '" placeholder="' + (isSave ? '' : 'Select a file...') + '">' +
        '</div>' +
        '<div class="server-file-buttons">' +
            '<button class="server-file-btn server-file-btn-primary server-file-btn-action">' + (isSave ? 'Save' : 'Open') + '</button>' +
            '<button class="server-file-btn server-file-btn-cancel">Cancel</button>' +
        '</div>' +
        (isSave ? '<div class="server-file-quota"></div>' : '');

    overlay.appendChild(dialog);
    var titlebar = dialog.querySelector('.server-file-titlebar');
    if (titlebar) makeDialogDraggable(titlebar, dialog);

    var locationInput = dialog.querySelector('.server-file-location-path');
    var entriesContainer = dialog.querySelector('.server-file-entries');
    var filenameInput = dialog.querySelector('.server-file-name-input');
    var actionBtn = dialog.querySelector('.server-file-btn-action');
    var cancelBtn = dialog.querySelector('.server-file-btn-cancel');
    var closeBtn = dialog.querySelector('.server-file-titlebar-close');
    var upBtn = dialog.querySelector('.server-file-btn-up');
    var newDirBtn = dialog.querySelector('.server-file-btn-newdir');
    var quotaDiv = dialog.querySelector('.server-file-quota');

    function renderEntries() {
        entriesContainer.innerHTML = '';
        var sorted = entries.slice().sort(function(a, b) {
            var aDir = a.name.endsWith('/');
            var bDir = b.name.endsWith('/');
            if (aDir && !bDir) return -1;
            if (!aDir && bDir) return 1;
            return a.name.localeCompare(b.name);
        });

        sorted.forEach(function(entry) {
            var row = document.createElement('div');
            row.className = 'server-file-row';

            var isDir = entry.name.endsWith('/');
            var displayName = isDir ? entry.name.slice(0, -1) : entry.name;
            var sizeStr = isDir ? '' : formatFileSize(entry.size || 0);
            var dateStr = entry.mtime ? formatFileDate(entry.mtime) : '';

            row.dataset.rawName = entry.name;
            var iconSpan = document.createElement('span');
            iconSpan.className = 'file-icon server-file-col-icon';
            iconSpan.textContent = isDir ? '\uD83D\uDCC1' : '\uD83D\uDCC4';
            var nameSpan = document.createElement('span');
            nameSpan.className = 'server-file-col-name';
            nameSpan.textContent = displayName;
            var sizeSpan = document.createElement('span');
            sizeSpan.className = 'server-file-col-size';
            sizeSpan.textContent = sizeStr;
            var dateSpan = document.createElement('span');
            dateSpan.className = 'server-file-col-date';
            dateSpan.textContent = dateStr;
            row.appendChild(iconSpan);
            row.appendChild(nameSpan);
            row.appendChild(sizeSpan);
            row.appendChild(dateSpan);

            row.addEventListener('click', function() {
                entriesContainer.querySelectorAll('.server-file-row').forEach(function(r) { r.classList.remove('selected'); });
                row.classList.add('selected');
                if (!isDir) filenameInput.value = displayName;
            });

            row.addEventListener('dblclick', function() {
                if (isDir) {
                    var newPath = currentPath ? currentPath + '/' + displayName : displayName;
                    navigateTo(newPath);
                } else if (!isSave) {
                    filenameInput.value = displayName;
                    actionBtn.click();
                }
            });

            entriesContainer.appendChild(row);
        });
    }

    async function navigateTo(dirPath) {
        if (navigating) return;
        navigating = true;
        var targetPath = clampDialogPathToRoot(dirPath, rootPath);
        currentPath = targetPath;
        locationInput.value = locationScheme + ':/' + getDialogPathRelativeToRoot(currentPath, rootPath);

        try {
            if (dirCache[targetPath] !== undefined) {
                entries = dirCache[targetPath];
                renderEntries();
                navigating = false;
                return;
            }

            entriesContainer.innerHTML = '<div class="server-file-loading">Loading...</div>';
            var rawEntries;
            try {
                rawEntries = await window.virtualFS.list(targetPath || '');
            } catch (vfsErr) {
                var rawApi = window.virtualFS && window.virtualFS.raw;
                if (!rawApi || typeof rawApi.list !== 'function') throw vfsErr;
                rawEntries = await rawApi.list(targetPath || '');
            }
            entries = rawEntries.map(function(e) {
                return {
                    name: e.name + (e.isDir ? '/' : ''),
                    size: e.size || 0,
                    mtime: e.modified ? new Date(e.modified).toISOString() : ''
                };
            });
            dirCache[targetPath] = entries;
            renderEntries();
        } catch (err) {
            if (/not found|does not exist/i.test(err.message)) {
                try {
                    try {
                        await window.virtualFS.mkdir(targetPath, 'file-dialog');
                    } catch (vfsMkdirErr) {
                        var rawApiMkdir = window.virtualFS && window.virtualFS.raw;
                        if (!rawApiMkdir || typeof rawApiMkdir.mkdir !== 'function') throw vfsMkdirErr;
                        await rawApiMkdir.mkdir(targetPath, 'file-dialog');
                    }
                    var rawEntries2;
                    try {
                        rawEntries2 = await window.virtualFS.list(targetPath);
                    } catch (vfsListErr2) {
                        var rawApiList = window.virtualFS && window.virtualFS.raw;
                        if (!rawApiList || typeof rawApiList.list !== 'function') throw vfsListErr2;
                        rawEntries2 = await rawApiList.list(targetPath);
                    }
                    entries = rawEntries2.map(function(e) {
                        return {
                            name: e.name + (e.isDir ? '/' : ''),
                            size: e.size || 0,
                            mtime: e.modified ? new Date(e.modified).toISOString() : ''
                        };
                    });
                    dirCache[targetPath] = entries;
                    renderEntries();
                } catch (mkErr) {
                    entriesContainer.innerHTML = '<div class="server-file-error">Could not create directory.</div>';
                }
            } else {
                entriesContainer.innerHTML = '<div class="server-file-error">Error: ' + err.message + '</div>';
            }
        }
        navigating = false;
    }

    upBtn.addEventListener('click', function() {
        if (!currentPath || currentPath === '' || currentPath === rootPath) return;
        var parts = currentPath.split('/').filter(Boolean);
        parts.pop();
        navigateTo(clampDialogPathToRoot(parts.join('/'), rootPath));
    });

    if (newDirBtn) {
        newDirBtn.addEventListener('click', function() {
            var existing = dialog.querySelector('.server-file-newdir-inline');
            if (existing) { existing.querySelector('input').focus(); return; }

            var toolbar = dialog.querySelector('.server-file-toolbar');
            var wrapper = document.createElement('div');
            wrapper.className = 'server-file-newdir-inline';
            wrapper.innerHTML = '<input type="text" placeholder="Folder name..." autofocus><button>OK</button><button>\u2715</button>';
            toolbar.appendChild(wrapper);

            var input = wrapper.querySelector('input');
            var okBtn = wrapper.querySelectorAll('button')[0];
            var cancelNewDir = wrapper.querySelectorAll('button')[1];

            var doCreate = async function() {
                var folderName = input.value.trim();
                if (!folderName) { wrapper.remove(); return; }
                var newPath = currentPath ? currentPath + '/' + folderName : folderName;
                try {
                    await window.virtualFS.mkdir(newPath, 'file-dialog');
                    wrapper.remove();
                    delete dirCache[currentPath];
                    await navigateTo(currentPath);
                } catch (err) {
                    if (/already exists/i.test(err.message)) {
                        wrapper.remove();
                        navigateTo(newPath);
                    } else {
                        input.style.borderColor = '#f44336';
                    }
                }
            };

            okBtn.addEventListener('click', doCreate);
            cancelNewDir.addEventListener('click', function() { wrapper.remove(); });
            input.addEventListener('keydown', function(e) {
                if (e.key === 'Enter') { e.stopPropagation(); doCreate(); }
                else if (e.key === 'Escape') { e.stopPropagation(); wrapper.remove(); }
            });
            setTimeout(function() { input.focus(); }, 50);
        });
    }

    // Load VFS quota (save mode only)
    if (quotaDiv) {
        (async function() {
            try {
                var q = await window.virtualFS.quota();
                var pct = q.quota > 0 ? (q.usage / q.quota * 100) : 0;
                var usedStr = formatFileSize(q.usage);
                var totalStr = formatFileSize(q.quota);
                var barClass = '';
                if (pct > 90) barClass = 'critical';
                else if (pct > 75) barClass = 'warning';
                quotaDiv.innerHTML = '<span>Storage: ' + usedStr + ' / ' + totalStr + ' used</span>' +
                    '<div class="server-file-quota-bar">' +
                        '<div class="server-file-quota-fill ' + barClass + '" style="width: ' + Math.min(pct, 100) + '%"></div>' +
                    '</div>';
            } catch (err) {
                quotaDiv.textContent = '';
            }
        })();
    }

    return {
        overlay: overlay,
        dialog: dialog,
        navigateTo: navigateTo,
        filenameInput: filenameInput,
        actionBtn: actionBtn,
        cancelBtn: cancelBtn,
        closeBtn: closeBtn,
        compressCheck: null,
        entries: function() { return entries; },
        currentPath: function() { return currentPath; },
        savePath: function() { appStorage.setItem(storageKey, currentPath); },
        initialPath: currentPath
    };
}

// ===== VFS SAVE DIALOG =====

/**
 * Show Win95-style VFS file save dialog.
 * @param {string} defaultFilename
 * @param {string} content - Content to save (string or binary)
 * @param {Object} [options] - { recentApp, mimeType, rawBinary }
 * @returns {Promise<{saved: boolean, path: string|null}>}
 */
function showVfsSaveDialog(defaultFilename, content, options) {
    options = options || {};
    return new Promise(function(resolve) {
        if (currentDialog) currentDialog.remove();

        var fb = createVfsFileBrowser({
            mode: 'save',
            defaultFilename: defaultFilename,
            rootPath: options.rootPath,
            locationScheme: options.locationScheme,
            storageKey: options.storageKey,
            title: options.title
        });

        document.body.appendChild(fb.overlay);
        currentDialog = fb.overlay;

        var doCancel = function() { closeDialog(); resolve({ saved: false, path: null }); };

        fb.cancelBtn.addEventListener('click', doCancel);
        fb.closeBtn.addEventListener('click', doCancel);

        fb.actionBtn.addEventListener('click', async function() {
            var filename = fb.filenameInput.value.trim();
            if (!filename) {
                fb.filenameInput.style.borderColor = '#f44336';
                fb.filenameInput.focus();
                return;
            }

            var curPath = fb.currentPath();
            var curEntries = fb.entries();
            var fullPath = curPath ? curPath + '/' + filename : filename;

            // Check overwrite
            var existingFile = curEntries.find(function(e) { return e.name === filename; });
            if (existingFile) {
                var overwrite = confirm('"' + filename + '" already exists.\nOverwrite?');
                if (!overwrite) return;
                try {
                    await window.virtualFS.deleteFile(fullPath);
                } catch (err) { /* ignore - write will overwrite anyway */ }
            }

            fb.actionBtn.textContent = 'Saving...';
            fb.actionBtn.disabled = true;
            try {
                var appId = options.recentApp || options.app || 'save-dialog';
                var mimeType = options.mimeType || 'application/json';
                await window.virtualFS.write(fullPath, content, appId, mimeType);
                fb.savePath();
                recordRecentDocument({ backend: 'vfs', path: fullPath }, {
                    action: 'save',
                    app: options.recentApp || options.app || '',
                    source: 'home-save-dialog'
                });
                closeDialog();
                resolve(withStorageLocationMetadata({ saved: true, path: fullPath }, 'vfs', fullPath));
            } catch (err) {
                fb.actionBtn.textContent = 'Save';
                fb.actionBtn.disabled = false;
                if (/quota/i.test(err.message)) {
                    alert('Home storage quota exceeded. Delete some files to make room.');
                } else {
                    alert('Error saving file: ' + (err && err.message ? err.message : 'Unknown error'));
                }
            }
        });

        fb.navigateTo(fb.initialPath);
        setTimeout(function() { fb.filenameInput.focus(); }, 100);

        var handleKeydown = function(e) {
            if (currentDialog !== fb.overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doCancel(); }
        };
        document.addEventListener('keydown', handleKeydown);
        fb.overlay.addEventListener('click', function(e) { if (e.target === fb.overlay) { document.removeEventListener('keydown', handleKeydown); doCancel(); } });
    });
}

// ===== VFS OPEN DIALOG =====

/**
 * Show Win95-style VFS file open dialog.
 * @param {Object} [options] - { binary, recentApp }
 * @returns {Promise<{loaded: boolean, content: *|null, filename: string|null, path: string|null}>}
 */
function showVfsOpenDialog(options) {
    options = options || {};
    return new Promise(function(resolve) {
        if (currentDialog) currentDialog.remove();

        var fb = createVfsFileBrowser({
            mode: 'open',
            defaultFilename: '',
            rootPath: options.rootPath,
            locationScheme: options.locationScheme,
            storageKey: options.storageKey,
            title: options.title
        });

        document.body.appendChild(fb.overlay);
        currentDialog = fb.overlay;

        var doCancel = function() { closeDialog(); resolve({ loaded: false, content: null, filename: null, path: null }); };

        fb.cancelBtn.addEventListener('click', doCancel);
        fb.closeBtn.addEventListener('click', doCancel);

        fb.actionBtn.addEventListener('click', async function() {
            var filename = fb.filenameInput.value.trim();
            if (!filename) { fb.filenameInput.focus(); return; }

            var curPath = fb.currentPath();
            var fullPath = curPath ? curPath + '/' + filename : filename;
            var curEntries = typeof fb.entries === 'function' ? fb.entries() : [];
            var selectedEntry = Array.isArray(curEntries) ? curEntries.find(function(entry) { return entry && entry.name === filename; }) : null;

            fb.actionBtn.textContent = 'Loading...';
            fb.actionBtn.disabled = true;
            try {
                selectedEntry = await hydrateVfsOpenEntryMetadata(fullPath, selectedEntry);
                logMediaStorageDiagnostic(options, 'home-open-selected-entry', {
                    path: fullPath,
                    size: Number(selectedEntry && selectedEntry.size || 0) || 0,
                    mimeType: String(selectedEntry && selectedEntry.mimeType || '').trim(),
                    referenceOnly: shouldReturnStorageReference(options),
                    binary: isStorageBinaryOpen(options)
                });
                if (shouldReturnStorageReference(options)) {
                    fb.savePath();
                    recordRecentDocument({ backend: 'vfs', path: fullPath }, {
                        action: 'open',
                        app: options.recentApp || options.app || '',
                        source: 'home-open-dialog'
                    });
                    closeDialog();
                    var homeReferencePayload = isStorageBinaryOpen(options)
                        ? await buildAutomaticStorageBinaryReferencePayload(filename, fullPath, 'vfs', selectedEntry, options)
                        : buildStorageReferenceOpenPayload(filename, fullPath, 'vfs', selectedEntry);
                    resolve(Object.assign(
                        { source: 'home' },
                        withStorageLocationMetadata(homeReferencePayload, 'vfs', fullPath)
                    ));
                    logMediaStorageDiagnostic(options, 'home-open-reference-only', {
                        path: fullPath,
                        hasUrl: !!(homeReferencePayload && homeReferencePayload.url),
                        hasBlob: !!(homeReferencePayload && homeReferencePayload.blob instanceof Blob)
                    });
                    return;
                }
                try {
                    assertStorageTextOpenWithinLimit(selectedEntry && selectedEntry.size, filename, options);
                } catch (limitErr) {
                    logMediaStorageDiagnostic(options, 'home-open-limit-hit', {
                        path: fullPath,
                        size: Number(selectedEntry && selectedEntry.size || 0) || 0,
                        message: limitErr && limitErr.message ? limitErr.message : ''
                    });
                    if (shouldReturnStorageReferenceOnLimit(options) || isStorageBinaryOpen(options)) {
                        fb.savePath();
                        recordRecentDocument({ backend: 'vfs', path: fullPath }, {
                            action: 'open',
                            app: options.recentApp || options.app || '',
                            source: 'home-open-dialog'
                        });
                        closeDialog();
                        resolve(Object.assign(
                            { source: 'home' },
                            withStorageLocationMetadata(await buildAutomaticStorageLargeOpenPayload(
                                filename,
                                fullPath,
                                'vfs',
                                selectedEntry,
                                options,
                                limitErr.message || ''
                            ), 'vfs', fullPath)
                        ));
                        logMediaStorageDiagnostic(options, 'home-open-large-payload', {
                            path: fullPath
                        });
                        return;
                    }
                    throw limitErr;
                }
                logMediaStorageDiagnostic(options, 'home-open-direct-read', {
                    path: fullPath,
                    size: Number(selectedEntry && selectedEntry.size || 0) || 0
                });
                var result = await window.virtualFS.read(fullPath);
                var fileContent = await decodeVfsOpenContent(result.data, filename, options);
                fb.savePath();
                recordRecentDocument({ backend: 'vfs', path: fullPath }, {
                    action: 'open',
                    app: options.recentApp || options.app || '',
                    source: 'home-open-dialog'
                });
                closeDialog();
                resolve(Object.assign({ source: 'home' }, withStorageLocationMetadata({
                    loaded: true,
                    content: fileContent,
                    filename: result.metadata.name,
                    path: fullPath,
                    mimeType: (result.metadata && result.metadata.mimeType) ? result.metadata.mimeType : '',
                    size: Number(result.metadata && result.metadata.size || selectedEntry && selectedEntry.size || 0) || 0
                }, 'vfs', fullPath)));
            } catch (err) {
                fb.actionBtn.textContent = 'Open';
                fb.actionBtn.disabled = false;
                if (/not found/i.test(err.message)) {
                    alert('File not found in Home storage.');
                } else {
                    alert('Error loading file: ' + err.message);
                }
            }
        });

        fb.navigateTo(fb.initialPath);

        var handleKeydown = function(e) {
            if (currentDialog !== fb.overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doCancel(); }
        };
        document.addEventListener('keydown', handleKeydown);
        fb.overlay.addEventListener('click', function(e) { if (e.target === fb.overlay) { document.removeEventListener('keydown', handleKeydown); doCancel(); } });
    });
}

function showVfsDirectoryDialog(options) {
    options = options || {};
    return new Promise(function(resolve) {
        if (currentDialog) currentDialog.remove();

        var fb = createVfsFileBrowser({
            mode: 'save',
            defaultFilename: '',
            rootPath: options.rootPath,
            locationScheme: options.locationScheme,
            storageKey: options.storageKey,
            title: options.title
        });

        document.body.appendChild(fb.overlay);
        currentDialog = fb.overlay;

        var titleSpan = fb.overlay.querySelector('.server-file-titlebar span');
        if (titleSpan) titleSpan.textContent = options.title || 'Select Folder';
        if (fb.actionBtn) fb.actionBtn.textContent = 'Select';
        var nameRow = fb.overlay.querySelector('.vfs-file-name-row');
        if (nameRow) nameRow.style.display = 'none';

        var doCancel = function() { closeDialog(); resolve({ selected: false, path: null }); };

        fb.cancelBtn.addEventListener('click', doCancel);
        fb.closeBtn.addEventListener('click', doCancel);

        fb.actionBtn.addEventListener('click', function() {
            var curPath = fb.currentPath() || '';
            fb.savePath();
            closeDialog();
            resolve(withStorageLocationMetadata({ selected: true, path: curPath }, 'vfs', curPath));
        });

        fb.navigateTo(fb.initialPath);

        var handleKeydown = function(e) {
            if (currentDialog !== fb.overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doCancel(); }
        };
        document.addEventListener('keydown', handleKeydown);
        fb.overlay.addEventListener('click', function(e) { if (e.target === fb.overlay) { document.removeEventListener('keydown', handleKeydown); doCancel(); } });
    });
}

// ===== SILENT VFS SAVE =====

/**
 * Save directly to VFS without showing a dialog.
 * @param {string} path - Full VFS path
 * @param {string} content - Content to save
 * @param {Object} [options] - { appId, mimeType }
 * @returns {Promise<{saved: boolean, path: string}>}
 */
async function silentVfsSave(path, content, options) {
    options = options || {};
    var appId = options.appId || 'silent-save';
    var mimeType = options.mimeType || 'application/json';
    await window.virtualFS.write(path, content, appId, mimeType);
    recordRecentDocument({ backend: 'vfs', path: path }, {
        action: 'save',
        app: options.recentApp || options.appId || options.app || '',
        source: 'silent-home-save'
    });
    return { saved: true, path: path };
}

// ===== SERVER SAVE DIALOG =====

/**
 * Show Win95-style server file save dialog.
 * @param {string} defaultFilename
 * @param {string} jsonContent - JSON string to save
 * @returns {Promise<{saved: boolean, path: string|null}>}
 */
// options.rawBase64: content is already base64 (e.g. paint image), upload directly
// options.rawBinary: content is Blob/File/Uint8Array/ArrayBuffer, upload directly
// options.rawText: content is plain text, keep filename/extension
// options.noCompress: hide compression checkbox
function isRoomManifestFilename(filename) {
    return /(?:^|[\\/])[^\\/]+-room-manifest\.json$/i.test(String(filename || '').trim());
}

function isPermissionWriteError(err) {
    const text = String(err && err.message ? err.message : err || '');
    return /\b(?:EPERM|EACCES)\b/i.test(text) ||
        /permission\s+denied/i.test(text) ||
        /Error writing file/i.test(text);
}

function encodeDialogTextBase64(text) {
    return btoa(unescape(encodeURIComponent(String(text || ''))));
}

function normalizeServerSavePath(path) {
    return String(path || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/\/{2,}/g, '/')
        .replace(/\/+$/, '');
}

function stripStackedJsonCompressionExtensions(filename) {
    return String(filename || '').trim().replace(/(\.(json|br|gz))+$/gi, '').trim();
}

function normalizeJsonServerSaveFilename(filename, compress) {
    var baseName = stripStackedJsonCompressionExtensions(filename) || 'file';
    return baseName + (compress ? '.json.br' : '.json');
}

function createOverwriteTrashFileName(originalName) {
    const clean = String(originalName || 'file').replace(/[\\/]/g, '_');
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
    const randomPart = Math.random().toString(36).slice(2, 8);
    return clean + '__' + stamp + '_' + randomPart;
}

async function moveServerFileToTrashForOverwrite(fullPath) {
    const normalized = normalizeServerSavePath(fullPath);
    if (!normalized) throw new Error('Invalid path');
    if (!window.serverFiles || typeof window.serverFiles.moveFile !== 'function') {
        throw new Error('Server move is unavailable');
    }

    const trashDir = '.trash';
    const cleanName = normalized.split('/').pop() || 'file';
    const trashName = createOverwriteTrashFileName(cleanName);
    const trashPath = trashDir + '/' + trashName;
    const metaFilename = '.' + trashName + '.meta.json';
    const moveOptions = { forceHttp: true, allowHttpFallback: true };

    if (typeof window.serverFiles.mkdir === 'function') {
        try {
            await window.serverFiles.mkdir(trashDir, moveOptions);
        } catch (err) {
            if (!err || err.message !== 'ALREADY_EXISTS') throw err;
        }
    }

    await window.serverFiles.moveFile(normalized, trashPath, moveOptions);

    const metadata = {
        originalPath: normalized,
        isDir: false,
        deletedAt: new Date().toISOString(),
        deletedBy: (typeof window.getPlayerName === 'function' ? (window.getPlayerName() || '') : ''),
        reason: 'room-manifest-overwrite'
    };

    try {
        await window.serverFiles.uploadFile(metaFilename, encodeDialogTextBase64(JSON.stringify(metadata)), trashDir, moveOptions);
    } catch (err) {
        try { await window.serverFiles.moveFile(trashPath, normalized, moveOptions); } catch (rollbackErr) { /* ignore */ }
        throw err;
    }

    return {
        originalPath: normalized,
        trashPath: trashPath,
        metaPath: trashDir + '/' + metaFilename
    };
}

async function restoreServerFileMovedForOverwrite(moveInfo) {
    if (!moveInfo || !moveInfo.trashPath || !moveInfo.originalPath) return false;
    if (!window.serverFiles || typeof window.serverFiles.moveFile !== 'function') return false;
    try {
        await window.serverFiles.moveFile(moveInfo.trashPath, moveInfo.originalPath, { forceHttp: true, allowHttpFallback: true });
        return true;
    } catch (err) {
        return false;
    }
}

function showServerSaveDialog(defaultFilename, content, options) {
    options = options || {};
    return new Promise((resolve) => {
        if (currentDialog) currentDialog.remove();

        const fb = createFileBrowser({
            mode: 'save',
            defaultFilename: defaultFilename,
            noCompress: options.noCompress,
            rootPath: options.rootPath,
            locationScheme: options.locationScheme,
            storageKey: options.storageKey,
            title: options.title,
            defaultPath: options.defaultPath
        });

        document.body.appendChild(fb.overlay);
        currentDialog = fb.overlay;

        const doCancel = () => { closeDialog(); resolve({ saved: false, path: null }); };

        fb.cancelBtn.addEventListener('click', doCancel);
        fb.closeBtn.addEventListener('click', doCancel);

        fb.actionBtn.addEventListener('click', async () => {
            const filename = fb.filenameInput.value.trim();
            if (!filename) {
                fb.filenameInput.style.borderColor = '#f44336';
                fb.filenameInput.focus();
                return;
            }

            const rawBinary = !!options.rawBinary;
            const rawBase64 = !!options.rawBase64;
            const rawText = !!options.rawText;
            const genericMode = rawBinary || rawBase64 || rawText || options.noCompress;
            let compress = !!(fb.compressCheck && fb.compressCheck.checked);
            if (compress && isAlreadyCompressedImageFilename(filename)) {
                compress = false;
            }
            var finalName, baseName;
            if (genericMode) {
                // Generic file — keep extension as-is
                finalName = filename;
                if (compress && !/\.br$/i.test(finalName)) {
                    finalName = finalName + '.br';
                }
            } else {
                // JSON mode — normalize extension
                baseName = stripStackedJsonCompressionExtensions(filename) || 'file';
                finalName = normalizeJsonServerSaveFilename(baseName, compress);
            }

            const curPath = fb.currentPath();
            const curEntries = fb.entries();
            const isRoomManifestSave = isRoomManifestFilename(finalName);
            let roomManifestMovedAside = null;

            // Check overwrite
            const existingFile = curEntries.find(e => e.name === finalName);
            if (existingFile) {
                const overwrite = confirm(`"${finalName}" already exists.\nOverwrite?`);
                if (!overwrite) return;
                if (isRoomManifestSave) {
                    try {
                        roomManifestMovedAside = await moveServerFileToTrashForOverwrite(curPath ? curPath + '/' + finalName : finalName);
                    } catch (err) {
                        alert(
                            'Room manifest could not be moved to Trash before publishing.\n\n' +
                            'File Manager Delete works by moving files to Trash; Publish tried the same operation but it failed here.\n\n' +
                            (err && err.message ? err.message : 'Unknown error')
                        );
                        return;
                    }
                } else {
                    try {
                        await window.serverFiles.deleteFile(curPath ? curPath + '/' + finalName : finalName);
                    } catch (err) {
                        alert('Error overwriting file: ' + err.message);
                        return;
                    }
                }
            }

            fb.actionBtn.textContent = 'Saving...';
            fb.actionBtn.disabled = true;
            try {
                var payload;
                var actualName = finalName;
                if (rawBinary) {
                    if (compress) {
                        try {
                            var binaryBytes;
                            if (content instanceof Uint8Array) {
                                binaryBytes = content;
                            } else if (content instanceof ArrayBuffer) {
                                binaryBytes = new Uint8Array(content);
                            } else if (typeof Blob !== 'undefined' && content instanceof Blob) {
                                binaryBytes = new Uint8Array(await content.arrayBuffer());
                            } else {
                                throw new Error('Unsupported binary content for server save.');
                            }
                            payload = await brCompressBytesToBase64(binaryBytes);
                        } catch (brErr) {
                            console.warn('[save] Brotli failed, saving uncompressed:', brErr.message);
                            payload = content;
                            actualName = finalName.replace(/\.br$/i, '');
                        }
                    } else {
                        payload = content;
                    }
                } else if (rawBase64) {
                    if (compress) {
                        try {
                            payload = await brCompressBytesToBase64(base64ToUint8Array(content));
                        } catch (brErr) {
                            console.warn('[save] Brotli failed, saving uncompressed:', brErr.message);
                            payload = content;
                            actualName = finalName.replace(/\.br$/i, '');
                        }
                    } else {
                        payload = content;
                    }
                } else if (rawText) {
                    if (compress) {
                        try {
                            payload = await brCompress(content);
                        } catch (brErr) {
                            console.warn('[save] Brotli failed, saving uncompressed:', brErr.message);
                            payload = btoa(unescape(encodeURIComponent(content)));
                            actualName = finalName.replace(/\.br$/i, '');
                        }
                    } else {
                        payload = btoa(unescape(encodeURIComponent(content)));
                    }
                } else if (compress) {
                    try {
                        payload = await brCompress(content);
                    } catch (brErr) {
                        console.warn('[save] Brotli failed, saving uncompressed:', brErr.message);
                        payload = btoa(unescape(encodeURIComponent(content)));
                        actualName = baseName + '.json';
                    }
                } else {
                    payload = btoa(unescape(encodeURIComponent(content)));
                }
                const uploadOptions = isRoomManifestSave
                    ? { forceHttp: true, allowHttpFallback: true }
                    : undefined;
                await window.serverFiles.uploadFile(actualName, payload, curPath, uploadOptions);
                fb.savePath();
                const savedPath = (curPath ? curPath + '/' : '') + actualName;
                recordRecentServerDocument(savedPath, {
                    action: 'save',
                    app: options.recentApp || options.app || '',
                    source: 'server-save-dialog'
                });
                closeDialog();
                resolve(withStorageLocationMetadata({ saved: true, path: savedPath }, 'server', savedPath));
            } catch (err) {
                fb.actionBtn.textContent = 'Save';
                fb.actionBtn.disabled = false;
                const restoredMovedManifest = roomManifestMovedAside
                    ? await restoreServerFileMovedForOverwrite(roomManifestMovedAside)
                    : false;
                const movedManifestNotice = roomManifestMovedAside
                    ? (restoredMovedManifest
                        ? '\n\nThe previous room manifest was restored from Trash.'
                        : '\n\nThe previous room manifest was moved to Trash before the save failed.')
                    : '';
                if (err.message === 'QUOTA_EXCEEDED') {
                    alert('Server storage quota exceeded. Delete some files to make room.' + movedManifestNotice);
                } else if (/too\s*large/i.test(err.message || '')) {
                    alert('Upload too large for server limit.' + movedManifestNotice);
                } else if (err.message === 'NOT_LOGGED_IN') {
                    alert('Please log in to the server first.' + movedManifestNotice);
                } else if (isRoomManifestSave && isPermissionWriteError(err)) {
                    const blockedPath = (curPath ? curPath + '/' : '') + (actualName || finalName);
                    alert(
                        'Room manifest could not be published because the REMOTE filesystem refused writing the new file (EPERM).\n\n' +
                        (roomManifestMovedAside
                            ? (restoredMovedManifest
                                ? 'The previous manifest was restored from Trash.\n\n'
                                : 'The previous manifest was moved to Trash before the upload failed.\n\n')
                            : '') +
                        blockedPath
                    );
                } else {
                    alert('Error saving file: ' + (err && err.message ? err.message : 'Unknown error') + movedManifestNotice);
                }
            }
        });

        // Navigate to initial path
        fb.navigateTo(fb.initialPath);
        setTimeout(() => fb.filenameInput.focus(), 100);

        // Keyboard
        const handleKeydown = (e) => {
            if (currentDialog !== fb.overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doCancel(); }
        };
        document.addEventListener('keydown', handleKeydown);
        fb.overlay.addEventListener('click', (e) => { if (e.target === fb.overlay) { document.removeEventListener('keydown', handleKeydown); doCancel(); } });
    });
}

// ===== SERVER OPEN DIALOG =====

/**
 * Show Win95-style server file open dialog.
 * @returns {Promise<{loaded: boolean, content: string|null, blob?: Blob|null, filename: string|null, path: string|null}>}
 */
// options.binary: return raw base64 content instead of decoding to text
// options.rawBinary: return Blob payload instead of base64
function showServerOpenDialog(options) {
    options = options || {};
    return new Promise((resolve) => {
        if (currentDialog) currentDialog.remove();

        const fb = createFileBrowser({
            mode: 'open',
            defaultFilename: '',
            rootPath: options.rootPath,
            locationScheme: options.locationScheme,
            storageKey: options.storageKey,
            title: options.title,
            defaultPath: options.defaultPath
        });

        document.body.appendChild(fb.overlay);
        currentDialog = fb.overlay;

        const doCancel = () => { closeDialog(); resolve({ loaded: false, content: null, filename: null, path: null }); };

        fb.cancelBtn.addEventListener('click', doCancel);
        fb.closeBtn.addEventListener('click', doCancel);

        fb.actionBtn.addEventListener('click', async () => {
            const filename = fb.filenameInput.value.trim();
            if (!filename) { fb.filenameInput.focus(); return; }

            const curPath = fb.currentPath();
            const filePath = curPath ? curPath + '/' + filename : filename;
            const curEntries = typeof fb.entries === 'function' ? fb.entries() : [];
            const selectedEntry = Array.isArray(curEntries) ? curEntries.find(e => e && e.name === filename) : null;

            fb.actionBtn.textContent = 'Loading...';
            fb.actionBtn.disabled = true;
            try {
                if (shouldReturnStorageReference(options)) {
                    fb.savePath();
                    recordRecentServerDocument(filePath, {
                        action: 'open',
                        app: options.recentApp || options.app || '',
                        source: 'server-open-dialog'
                    });
                    closeDialog();
                    var serverReferencePayload = isStorageBinaryOpen(options)
                        ? await buildAutomaticStorageBinaryReferencePayload(filename, filePath, 'server', selectedEntry, options)
                        : buildStorageReferenceOpenPayload(filename, filePath, 'server', selectedEntry);
                    resolve(Object.assign(
                        { source: 'server' },
                        withStorageLocationMetadata(serverReferencePayload, 'server', filePath)
                    ));
                    return;
                }
                try {
                    assertStorageTextOpenWithinLimit(selectedEntry && selectedEntry.size, filename, options);
                } catch (limitErr) {
                    if (shouldReturnStorageReferenceOnLimit(options) || isStorageBinaryOpen(options)) {
                        fb.savePath();
                        recordRecentServerDocument(filePath, {
                            action: 'open',
                            app: options.recentApp || options.app || '',
                            source: 'server-open-dialog'
                        });
                        closeDialog();
                        resolve(Object.assign(
                            { source: 'server' },
                            withStorageLocationMetadata(await buildAutomaticStorageLargeOpenPayload(
                                filename,
                                filePath,
                                'server',
                                selectedEntry,
                                options,
                                limitErr.message || ''
                            ), 'server', filePath)
                        ));
                        return;
                    }
                    throw limitErr;
                }
                const result = await window.serverFiles.downloadFile(
                    filePath,
                    options.rawBinary ? { responseType: 'blob', decompress: !!options.decompress } : undefined
                );
                var fileContent;
                var fileBlob = null;
                if (options.rawBinary) {
                    fileBlob = result.blob || null;
                    fileContent = null;
                } else if (options.binary) {
                    // Return raw base64 for binary files (images etc)
                    fileContent = result.content;
                } else if (filename.endsWith('.br')) {
                    fileContent = await brDecompress(result.content);
                } else {
                    fileContent = decodeURIComponent(escape(atob(result.content)));
                }
                fb.savePath();
                recordRecentServerDocument(filePath, {
                    action: 'open',
                    app: options.recentApp || options.app || '',
                    source: 'server-open-dialog'
                });
                closeDialog();
                resolve(Object.assign({ source: 'server' }, withStorageLocationMetadata({
                    loaded: true,
                    content: fileContent,
                    blob: fileBlob,
                    filename: result.filename,
                    path: filePath,
                    mimeType: (result && result.metadata && result.metadata.mimeType) ? result.metadata.mimeType : '',
                    size: Number(result && result.metadata && result.metadata.size || selectedEntry && selectedEntry.size || 0) || 0
                }, 'server', filePath)));
            } catch (err) {
                fb.actionBtn.textContent = 'Open';
                fb.actionBtn.disabled = false;
                if (err.message === 'FILE_NOT_FOUND') {
                    alert('File not found on server.');
                } else {
                    alert('Error loading file: ' + err.message);
                }
            }
        });

        fb.navigateTo(fb.initialPath);

        const handleKeydown = (e) => {
            if (currentDialog !== fb.overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doCancel(); }
        };
        document.addEventListener('keydown', handleKeydown);
        fb.overlay.addEventListener('click', (e) => { if (e.target === fb.overlay) { document.removeEventListener('keydown', handleKeydown); doCancel(); } });
    });
}

function showServerDirectoryDialog(options) {
    options = options || {};
    return new Promise((resolve) => {
        if (currentDialog) currentDialog.remove();

        const fb = createFileBrowser({
            mode: 'save',
            defaultFilename: '',
            noCompress: true,
            rootPath: options.rootPath,
            locationScheme: options.locationScheme,
            storageKey: options.storageKey,
            title: options.title,
            defaultPath: options.defaultPath
        });

        document.body.appendChild(fb.overlay);
        currentDialog = fb.overlay;

        const titleSpan = fb.overlay.querySelector('.server-file-titlebar span');
        if (titleSpan) titleSpan.textContent = options.title || 'Select Folder';
        if (fb.actionBtn) fb.actionBtn.textContent = 'Select';
        const nameRow = fb.overlay.querySelector('.server-file-name-row');
        if (nameRow) nameRow.style.display = 'none';

        const doCancel = () => { closeDialog(); resolve({ selected: false, path: null }); };

        fb.cancelBtn.addEventListener('click', doCancel);
        fb.closeBtn.addEventListener('click', doCancel);

        fb.actionBtn.addEventListener('click', () => {
            const curPath = fb.currentPath() || '';
            fb.savePath();
            closeDialog();
            resolve(withStorageLocationMetadata({ selected: true, path: curPath }, 'server', curPath));
        });

        fb.navigateTo(fb.initialPath);

        const handleKeydown = (e) => {
            if (currentDialog !== fb.overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doCancel(); }
        };
        document.addEventListener('keydown', handleKeydown);
        fb.overlay.addEventListener('click', (e) => { if (e.target === fb.overlay) { document.removeEventListener('keydown', handleKeydown); doCancel(); } });
    });
}

function resetSaveDestinationPreference() {
    appStorage.removeItem('coc_save_destination');
    appStorage.removeItem('coc_load_source');
    appStorage.removeItem('coc_server_last_save_path');
}

// Silent server save — overwrites a file at a known path without showing any dialog
// options.rawBase64: content is already base64 encoded
// options.rawBinary: content is Blob/File/Uint8Array/ArrayBuffer
// options.rawText: content is plain text
async function silentServerSave(fullPath, content, compress, options) {
    options = options || {};
    var lastSlash = fullPath.lastIndexOf('/');
    var dirPath = lastSlash > 0 ? fullPath.substring(0, lastSlash) : '';
    var filename = lastSlash >= 0 ? fullPath.substring(lastSlash + 1) : fullPath;

    // Delete existing file first (overwrite)
    try { await window.serverFiles.deleteFile(fullPath); } catch (e) { /* may not exist */ }

    var payload;
    var actualName = filename;
    var shouldCompress = !!compress && !isAlreadyCompressedImageFilename(filename);
    if (shouldCompress && !/\.br$/i.test(actualName)) {
        actualName = actualName + '.br';
    }

    if (options.rawBinary) {
        if (shouldCompress) {
            try {
                var binaryBytes;
                if (content instanceof Uint8Array) {
                    binaryBytes = content;
                } else if (content instanceof ArrayBuffer) {
                    binaryBytes = new Uint8Array(content);
                } else if (typeof Blob !== 'undefined' && content instanceof Blob) {
                    binaryBytes = new Uint8Array(await content.arrayBuffer());
                } else {
                    throw new Error('Unsupported binary content for server save.');
                }
                payload = await brCompressBytesToBase64(binaryBytes);
            } catch (brErr) {
                payload = content;
                actualName = filename;
            }
        } else {
            payload = content;
            actualName = filename;
        }
    } else if (options.rawBase64) {
        if (shouldCompress) {
            try {
                payload = await brCompressBytesToBase64(base64ToUint8Array(content));
            } catch (brErr) {
                payload = content;
                actualName = filename;
            }
        } else {
            payload = content;
            actualName = filename;
        }
    } else if (options.rawText) {
        if (shouldCompress) {
            try {
                payload = await brCompress(content);
            } catch (brErr) {
                payload = btoa(unescape(encodeURIComponent(content)));
                actualName = filename.replace(/\.br$/i, '');
            }
        } else {
            payload = btoa(unescape(encodeURIComponent(content)));
            actualName = filename.replace(/\.br$/i, '');
        }
    } else if (shouldCompress && filename.endsWith('.br')) {
        try {
            payload = await brCompress(content);
        } catch (brErr) {
            payload = btoa(unescape(encodeURIComponent(content)));
            actualName = filename.replace(/\.br$/, '');
        }
    } else {
        payload = btoa(unescape(encodeURIComponent(content)));
        actualName = filename.replace(/\.br$/, '');
    }

    await window.serverFiles.uploadFile(actualName, payload, dirPath);
    var savedPath = (dirPath ? dirPath + '/' : '') + actualName;
    recordRecentServerDocument(savedPath, {
        action: 'save',
        app: options.recentApp || options.app || '',
        source: 'silent-server-save'
    });
    return { saved: true, path: savedPath };
}

// ===== SAVE FILE LOCALLY (File System Access API + fallback) =====

var SAVE_DEBUG_APP_IDS = {
    'aliens-character-sheet': true,
    'aliens-character-sheet-raster': true
};

function shouldTrackSaveDebug(context) {
    if (!context) return false;
    var appId = String(context.appId || '');
    var recentApp = String(context.recentApp || '');
    return !!(SAVE_DEBUG_APP_IDS[appId] || SAVE_DEBUG_APP_IDS[recentApp]);
}

function getSaveDebugState() {
    if (!window.__cocSaveDebugState) {
        window.__cocSaveDebugState = { entries: [] };
    }
    return window.__cocSaveDebugState;
}

function pushSaveDebug(stage, context, extra) {
    if (!shouldTrackSaveDebug(context)) return;
    var state = getSaveDebugState();
    var entry = Object.assign({
        stage: String(stage || ''),
        appId: String((context && context.appId) || ''),
        recentApp: String((context && context.recentApp) || '')
    }, extra || {});
    state.entries.push(entry);
    if (state.entries.length > 24) state.entries.splice(0, state.entries.length - 24);
    try {
        window.__lastSaveDebugEntry = entry;
    } catch (error) {}
}

window.pushSaveDebug = pushSaveDebug;

/**
 * Save a file using File System Access API (proper save-as dialog) with
 * fallback to blob+anchor download for unsupported browsers.
 *
 * CRITICAL: This function must be called in the same synchronous stack
 * as the user gesture (click). Do NOT await anything before calling this,
 * or the browser's transient activation will expire and the picker fails.
 *
 * @param {string} filename - Suggested filename
 * @param {Blob} blob - The file content as a Blob
 * @param {Array} [types] - Optional file type filters for the picker
 * @returns {Promise<{saved: boolean, name: string|null}>}
 */
async function saveFileLocally(filename, blob, types, debugContext) {
    var pickerType = typeof showSaveFilePicker;
    var activeBefore = navigator.userActivation ? !!navigator.userActivation.isActive : 'n/a';
    if (typeof showSaveFilePicker === 'function') {
        try {
            var ext = filename.lastIndexOf('.') !== -1 ? filename.substring(filename.lastIndexOf('.')) : '';
            var pickerTypes = types;
            if (!pickerTypes && ext) {
                pickerTypes = [{ description: 'File', accept: { [blob.type || 'application/octet-stream']: [ext] } }];
            }
            var pickerOpts = { suggestedName: filename };
            if (pickerTypes) pickerOpts.types = pickerTypes;
            var handle = await showSaveFilePicker(pickerOpts);
            var writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            pushSaveDebug('local-enter', debugContext, {
                picker: pickerType,
                ua: activeBefore
            });
            pushSaveDebug('local-success', debugContext, {
                picker: 'function',
                ua: navigator.userActivation ? !!navigator.userActivation.isActive : 'n/a'
            });
            return { saved: true, name: handle.name };
        } catch (err) {
            pushSaveDebug('local-enter', debugContext, {
                picker: pickerType,
                ua: activeBefore
            });
            pushSaveDebug('local-error', debugContext, {
                picker: 'function',
                ua: navigator.userActivation ? !!navigator.userActivation.isActive : 'n/a',
                err: (err && (err.name || err.message)) || 'unknown'
            });
            if (err.name === 'AbortError') return { saved: false, name: null };
            // Fall through to blob+anchor on other errors
        }
    }
    // Fallback: blob + anchor download
    pushSaveDebug('local-enter', debugContext, {
        picker: pickerType,
        ua: activeBefore
    });
    pushSaveDebug('local-fallback', debugContext, {
        picker: pickerType,
        ua: navigator.userActivation ? !!navigator.userActivation.isActive : 'n/a',
        dest: 'download'
    });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return { saved: true, name: filename };
}

// ===== APP-BRIDGE FILE DIALOGS =====
// These are invoked by apps (running in iframes) via postMessage.
// They render in the host document so dialogs can escape the iframe.

/**
 * Show save-destination selector for an app.
 * Options:
 *   hasVfs      - show VFS option (based on app permissions)
 *   canCompress - show Brotli compress checkbox
 *   extraFields - optional HTML injected before destination radios
 * Returns: { dest: 'download'|'vfs'|'server', compress: boolean, formValues: {} } or null
 */
function showAppFileSaveSelector(options) {
    options = options || {};
    return new Promise(function (resolve) {
        if (currentDialog) currentDialog.remove();

        var overlay = document.createElement('div');
        overlay.className = 'custom-dialog-overlay';

        var dialog = document.createElement('div');
        dialog.className = 'custom-dialog';

        var bodyHtml = '';

        // Inject app-specific extra fields (e.g., "What to save" radios)
        if (options.extraFields) {
            bodyHtml += '<div style="margin-bottom:14px;">' + options.extraFields + '</div>';
        }

        // Destination radios
        bodyHtml += '<div style="margin-bottom:10px;"><strong style="display:block;margin-bottom:8px;font-size:13px;">Where to save</strong>';
        bodyHtml += '<label style="display:flex;align-items:flex-start;padding:10px;margin-bottom:6px;background:var(--dialog-option-bg,#f5f5f5);border-radius:6px;cursor:pointer;border:2px solid transparent;">' +
            '<input type="radio" name="appSaveDest" value="download" checked style="margin-right:10px;margin-top:2px;accent-color:#4CAF50;">' +
            '<div><strong style="display:block;margin-bottom:2px;">\uD83D\uDCE5 Save to This Device</strong>' +
            '<span style="font-size:11px;color:var(--text-muted,#666);">Save to your computer</span></div></label>';

        if (options.hasVfs) {
            bodyHtml += '<label style="display:flex;align-items:flex-start;padding:10px;margin-bottom:6px;background:var(--dialog-option-bg,#f5f5f5);border-radius:6px;cursor:pointer;border:2px solid transparent;">' +
                '<input type="radio" name="appSaveDest" value="vfs" style="margin-right:10px;margin-top:2px;accent-color:#4CAF50;">' +
                '<div><strong style="display:block;margin-bottom:2px;">\uD83D\uDCBE Save to Home</strong>' +
                '<span style="font-size:11px;color:var(--text-muted,#666);">Vellum OS home storage</span></div></label>';
        }

        bodyHtml += '<label style="display:flex;align-items:flex-start;padding:10px;margin-bottom:6px;background:var(--dialog-option-bg,#f5f5f5);border-radius:6px;cursor:pointer;border:2px solid transparent;">' +
            '<input type="radio" name="appSaveDest" value="server" style="margin-right:10px;margin-top:2px;accent-color:#4CAF50;">' +
            '<div><strong style="display:block;margin-bottom:2px;">\uD83C\uDF10 Save to Server</strong>' +
            '<span style="font-size:11px;color:var(--text-muted,#666);">Server storage (accessible from any device)</span></div></label>';
        bodyHtml += '</div>';

        // Compress checkbox
        if (options.canCompress) {
            bodyHtml += '<label style="display:flex;align-items:center;padding:8px 10px;background:var(--dialog-option-bg,#f5f5f5);border-radius:6px;cursor:pointer;font-size:13px;margin-top:6px;">' +
                '<input type="checkbox" name="appSaveCompress" checked style="margin-right:10px;accent-color:#4CAF50;">' +
                '<span>Compress file (Brotli .br)</span></label>';
        }

        dialog.innerHTML =
            '<div class="custom-dialog-header info">' +
            '<span class="dialog-icon">\uD83D\uDCBE</span><h3>Save</h3></div>' +
            '<div class="custom-dialog-body">' + bodyHtml + '</div>' +
            '<div class="custom-dialog-footer"></div>';

        overlay.appendChild(dialog);

        var footer = dialog.querySelector('.custom-dialog-footer');

        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        footer.appendChild(cancelBtn);

        var saveBtn = document.createElement('button');
        saveBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        saveBtn.textContent = 'Continue';
        footer.appendChild(saveBtn);

        document.body.appendChild(overlay);
        currentDialog = overlay;
        var header = dialog.querySelector('.custom-dialog-header');
        if (header) makeDialogDraggable(header, dialog);

        function collectFormValues() {
            var formValues = {};
            var inputs = dialog.querySelectorAll('input[name], select[name]');
            for (var i = 0; i < inputs.length; i++) {
                var el = inputs[i];
                var n = el.name;
                if (n === 'appSaveDest' || n === 'appSaveCompress') continue; // handled separately
                if (el.type === 'radio') {
                    if (el.checked) formValues[n] = el.value;
                } else if (el.type === 'checkbox') {
                    formValues[n] = el.checked;
                } else {
                    formValues[n] = el.value;
                }
            }
            return formValues;
        }

        var doCancel = function () { closeDialog(); resolve(null); };
        var doConfirm = function () {
            var dest = dialog.querySelector('input[name="appSaveDest"]:checked').value;
            var compressEl = dialog.querySelector('input[name="appSaveCompress"]');
            var compress = compressEl ? compressEl.checked : false;
            var formValues = collectFormValues();
            closeDialog();
            resolve({ dest: dest, compress: compress, formValues: formValues });
        };

        cancelBtn.onclick = doCancel;
        saveBtn.onclick = doConfirm;
        setTimeout(function () { saveBtn.focus(); }, 50);

        var handleKeydown = function (e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doCancel(); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doConfirm(); }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); doCancel(); } });
    });
}

/**
 * Show open-source selector for an app.
 * Options:
 *   hasVfs - show VFS option (based on app permissions)
 * Returns: { source: 'file'|'vfs'|'server' } or null
 */
function showAppFileOpenSelector(options) {
    options = options || {};
    return new Promise(function (resolve) {
        if (currentDialog) currentDialog.remove();

        var overlay = document.createElement('div');
        overlay.className = 'custom-dialog-overlay';

        var dialog = document.createElement('div');
        dialog.className = 'custom-dialog';

        var bodyHtml = '<div style="margin-bottom:10px;"><strong style="display:block;margin-bottom:8px;font-size:13px;">Open from</strong>';

        bodyHtml += '<label style="display:flex;align-items:flex-start;padding:10px;margin-bottom:6px;background:var(--dialog-option-bg,#f5f5f5);border-radius:6px;cursor:pointer;border:2px solid transparent;">' +
            '<input type="radio" name="appOpenSrc" value="file" checked style="margin-right:10px;margin-top:2px;accent-color:#4CAF50;">' +
            '<div><strong style="display:block;margin-bottom:2px;">\uD83D\uDCE5 Open from File</strong>' +
            '<span style="font-size:11px;color:var(--text-muted,#666);">Open a .json file from your computer</span></div></label>';

        if (options.hasVfs) {
            bodyHtml += '<label style="display:flex;align-items:flex-start;padding:10px;margin-bottom:6px;background:var(--dialog-option-bg,#f5f5f5);border-radius:6px;cursor:pointer;border:2px solid transparent;">' +
                '<input type="radio" name="appOpenSrc" value="vfs" style="margin-right:10px;margin-top:2px;accent-color:#4CAF50;">' +
                '<div><strong style="display:block;margin-bottom:2px;">\uD83D\uDCBE Open from Home</strong>' +
                '<span style="font-size:11px;color:var(--text-muted,#666);">Browse your Vellum OS home storage</span></div></label>';
        }

        bodyHtml += '<label style="display:flex;align-items:flex-start;padding:10px;margin-bottom:6px;background:var(--dialog-option-bg,#f5f5f5);border-radius:6px;cursor:pointer;border:2px solid transparent;">' +
            '<input type="radio" name="appOpenSrc" value="server" style="margin-right:10px;margin-top:2px;accent-color:#4CAF50;">' +
            '<div><strong style="display:block;margin-bottom:2px;">\uD83C\uDF10 Open from Server</strong>' +
            '<span style="font-size:11px;color:var(--text-muted,#666);">Browse your server storage</span></div></label>';
        bodyHtml += '</div>';

        dialog.innerHTML =
            '<div class="custom-dialog-header info">' +
            '<span class="dialog-icon">\uD83D\uDCC2</span><h3>Open</h3></div>' +
            '<div class="custom-dialog-body">' + bodyHtml + '</div>' +
            '<div class="custom-dialog-footer"></div>';

        overlay.appendChild(dialog);

        var footer = dialog.querySelector('.custom-dialog-footer');

        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        footer.appendChild(cancelBtn);

        var openBtn = document.createElement('button');
        openBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        openBtn.textContent = 'Continue';
        footer.appendChild(openBtn);

        document.body.appendChild(overlay);
        currentDialog = overlay;
        var header = dialog.querySelector('.custom-dialog-header');
        if (header) makeDialogDraggable(header, dialog);

        var doCancel = function () { closeDialog(); resolve(null); };
        var doConfirm = function () {
            var src = dialog.querySelector('input[name="appOpenSrc"]:checked').value;
            closeDialog();
            resolve({ source: src });
        };

        cancelBtn.onclick = doCancel;
        openBtn.onclick = doConfirm;
        setTimeout(function () { openBtn.focus(); }, 50);

        var handleKeydown = function (e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doCancel(); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doConfirm(); }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); doCancel(); } });
    });
}

/**
 * Show native file picker to open a file from the user's computer.
 * Reads the file content and decompresses .br files.
 * Returns text/base64 payloads by default, or Blob payloads when options.rawBinary is true.
 */
function showFileUploadPicker(options) {
    options = options || {};
    return new Promise(function (resolve) {
        var input = document.createElement('input');
        input.type = 'file';
        input.accept = (typeof options.accept === 'string' && options.accept.trim()) ? options.accept.trim() : '.json,.br';
        input.multiple = !!options.multiple;
        input.style.display = 'none';

        var resolved = false;
        input.addEventListener('change', async function () {
            if (resolved) return;
            resolved = true;
            var files = Array.from(input.files || []);
            if (!files.length) { resolve(null); return; }

            try {
                var binaryMode = !!options.binary;
                var rawBinaryMode = !!options.rawBinary;
                var mapFile = async function(file) {
                    var filename = file.name;
                    if (binaryMode) {
                        if (rawBinaryMode) {
                            return {
                                filename: filename,
                                blob: file,
                                content: null,
                                mimeType: file.type || 'application/octet-stream',
                                size: file.size || 0
                            };
                        }
                        var buf = await file.arrayBuffer();
                        return {
                            filename: filename,
                            content: uint8ArrayToBase64(new Uint8Array(buf)),
                            mimeType: file.type || 'application/octet-stream',
                            size: file.size || 0
                        };
                    }
                    var content;
                    if (filename.endsWith('.br')) {
                        // Read as ArrayBuffer, decompress
                        var brBuf = await file.arrayBuffer();
                        content = await brDecompress(uint8ArrayToBase64(new Uint8Array(brBuf)));
                    } else {
                        content = await file.text();
                    }
                    return {
                        content: content,
                        filename: filename,
                        mimeType: file.type || '',
                        size: file.size || 0
                    };
                };

                if (input.multiple) {
                    var results = [];
                    for (var i = 0; i < files.length; i++) {
                        try {
                            results.push(await mapFile(files[i]));
                        } catch (itemErr) {
                            results.push({
                                filename: files[i].name,
                                content: null,
                                mimeType: files[i].type || '',
                                size: files[i].size || 0,
                                error: itemErr && itemErr.message ? itemErr.message : String(itemErr || 'Read error')
                            });
                        }
                    }
                    resolve({ files: results });
                    return;
                }

                var mapped = await mapFile(files[0]);
                resolve(mapped);
            } catch (err) {
                resolve({ content: null, filename: files[0] ? files[0].name : null, error: err.message });
            } finally {
                if (input.parentNode) input.parentNode.removeChild(input);
            }
        });

        // Handle cancel (user closes file picker without selecting)
        input.addEventListener('cancel', function () {
            if (!resolved) { resolved = true; resolve(null); }
            if (input.parentNode) input.parentNode.removeChild(input);
        });

        document.body.appendChild(input);
        input.click();

        // Fallback: if no event fires within 60s, resolve null
        setTimeout(function () {
            if (!resolved) { resolved = true; resolve(null); }
            if (input.parentNode) input.parentNode.removeChild(input);
        }, 60000);
    });
}

// --- Vault Dialogs ---

/**
 * Show vault setup dialog (create new vault).
 * @returns {Promise<{name: string, password: string}|null>}
 */
function showVaultSetupDialog() {
    return new Promise(function (resolve) {
        if (currentDialog) { currentDialog.remove(); }

        var overlay = createDialogBase({ title: 'Create Encrypted Vault', message: 'Enter a name and master password for the new vault.', type: 'info', icon: '\uD83D\uDD10' });
        var body = overlay.querySelector('.custom-dialog-body');
        var footer = overlay.querySelector('.custom-dialog-footer');

        var nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'custom-dialog-input';
        nameInput.placeholder = 'Vault name (e.g. Personal, Campaign)';
        nameInput.style.marginTop = '10px';
        body.appendChild(nameInput);

        var pwInput = document.createElement('input');
        pwInput.type = 'password';
        pwInput.className = 'custom-dialog-input';
        pwInput.placeholder = 'Master password (min 8 characters)';
        pwInput.style.marginTop = '8px';
        body.appendChild(pwInput);

        var pw2Input = document.createElement('input');
        pw2Input.type = 'password';
        pw2Input.className = 'custom-dialog-input';
        pw2Input.placeholder = 'Confirm password';
        pw2Input.style.marginTop = '8px';
        body.appendChild(pw2Input);

        var errMsg = document.createElement('p');
        errMsg.style.cssText = 'color:#f44336;font-size:12px;margin:8px 0 0;min-height:16px;';
        body.appendChild(errMsg);

        function validate() {
            var n = nameInput.value.trim();
            var p = pwInput.value;
            var p2 = pw2Input.value;
            if (!n) { errMsg.textContent = 'Vault name is required.'; return null; }
            if (/[\/\\:]/.test(n)) { errMsg.textContent = 'Name cannot contain / \\ or :'; return null; }
            if (p.length < 8) { errMsg.textContent = 'Password must be at least 8 characters.'; return null; }
            if (p !== p2) { errMsg.textContent = 'Passwords do not match.'; return null; }
            errMsg.textContent = '';
            return { name: n, password: p };
        }

        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onclick = function () { closeDialog(); resolve(null); };

        var createBtn = document.createElement('button');
        createBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        createBtn.textContent = 'Create Vault';
        createBtn.onclick = function () {
            var v = validate();
            if (v) { closeDialog(); resolve(v); }
        };

        footer.appendChild(cancelBtn);
        footer.appendChild(createBtn);
        document.body.appendChild(overlay);
        currentDialog = overlay;
        setTimeout(function () { nameInput.focus(); }, 50);

        var handleKeydown = function (e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(null); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); var v = validate(); if (v) { document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(v); } }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(null); } });
    });
}

/**
 * Show vault unlock dialog.
 * @param {string} [vaultName] Optional vault name to display
 * @returns {Promise<string|null>} Password or null if cancelled
 */
function showVaultUnlockDialog(vaultName) {
    return new Promise(function (resolve) {
        if (currentDialog) { currentDialog.remove(); }

        var msg = vaultName ? 'Enter the master password to unlock vault "' + vaultName + '".' : 'Enter the master password to unlock your vaults.';
        var overlay = createDialogBase({ title: 'Unlock Vault', message: msg, type: 'warning', icon: '\uD83D\uDD12' });
        var body = overlay.querySelector('.custom-dialog-body');
        var footer = overlay.querySelector('.custom-dialog-footer');

        var pwInput = document.createElement('input');
        pwInput.type = 'password';
        pwInput.className = 'custom-dialog-input';
        pwInput.placeholder = 'Master password';
        pwInput.style.marginTop = '10px';
        body.appendChild(pwInput);

        var recoveryLink = document.createElement('a');
        recoveryLink.href = '#';
        recoveryLink.textContent = 'Use recovery key instead';
        recoveryLink.style.cssText = 'display:block;font-size:12px;margin-top:8px;color:#2196F3;';
        var useRecovery = false;
        recoveryLink.onclick = function (e) {
            e.preventDefault();
            useRecovery = !useRecovery;
            if (useRecovery) {
                pwInput.type = 'text';
                pwInput.placeholder = 'Recovery key (XXXX-XXXX-...)';
                pwInput.value = '';
                recoveryLink.textContent = 'Use password instead';
            } else {
                pwInput.type = 'password';
                pwInput.placeholder = 'Master password';
                pwInput.value = '';
                recoveryLink.textContent = 'Use recovery key instead';
            }
            pwInput.focus();
        };
        body.appendChild(recoveryLink);

        var errMsg = document.createElement('p');
        errMsg.style.cssText = 'color:#f44336;font-size:12px;margin:8px 0 0;min-height:16px;';
        body.appendChild(errMsg);

        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onclick = function () { closeDialog(); resolve(null); };

        var unlockBtn = document.createElement('button');
        unlockBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        unlockBtn.textContent = 'Unlock';
        unlockBtn.onclick = function () {
            var val = pwInput.value.trim();
            if (!val) { errMsg.textContent = 'Please enter a ' + (useRecovery ? 'recovery key' : 'password') + '.'; return; }
            // Return prefixed so caller knows the type
            closeDialog();
            resolve(useRecovery ? 'RECOVERY:' + val : val);
        };

        footer.appendChild(cancelBtn);
        footer.appendChild(unlockBtn);
        document.body.appendChild(overlay);
        currentDialog = overlay;
        setTimeout(function () { pwInput.focus(); }, 50);

        var handleKeydown = function (e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(null); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); unlockBtn.click(); }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(null); } });
    });
}

/**
 * Show change password dialog.
 * @returns {Promise<{oldPassword: string, newPassword: string}|null>}
 */
function showChangePasswordDialog() {
    return new Promise(function (resolve) {
        if (currentDialog) { currentDialog.remove(); }

        var overlay = createDialogBase({ title: 'Change Master Password', message: 'Enter your current password and a new password.', type: 'info', icon: '\uD83D\uDD11' });
        var body = overlay.querySelector('.custom-dialog-body');
        var footer = overlay.querySelector('.custom-dialog-footer');

        var oldPw = document.createElement('input');
        oldPw.type = 'password';
        oldPw.className = 'custom-dialog-input';
        oldPw.placeholder = 'Current password';
        oldPw.style.marginTop = '10px';
        body.appendChild(oldPw);

        var newPw = document.createElement('input');
        newPw.type = 'password';
        newPw.className = 'custom-dialog-input';
        newPw.placeholder = 'New password (min 8 characters)';
        newPw.style.marginTop = '8px';
        body.appendChild(newPw);

        var newPw2 = document.createElement('input');
        newPw2.type = 'password';
        newPw2.className = 'custom-dialog-input';
        newPw2.placeholder = 'Confirm new password';
        newPw2.style.marginTop = '8px';
        body.appendChild(newPw2);

        var errMsg = document.createElement('p');
        errMsg.style.cssText = 'color:#f44336;font-size:12px;margin:8px 0 0;min-height:16px;';
        body.appendChild(errMsg);

        function validate() {
            if (!oldPw.value) { errMsg.textContent = 'Current password is required.'; return null; }
            if (newPw.value.length < 8) { errMsg.textContent = 'New password must be at least 8 characters.'; return null; }
            if (newPw.value !== newPw2.value) { errMsg.textContent = 'New passwords do not match.'; return null; }
            errMsg.textContent = '';
            return { oldPassword: oldPw.value, newPassword: newPw.value };
        }

        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onclick = function () { closeDialog(); resolve(null); };

        var changeBtn = document.createElement('button');
        changeBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        changeBtn.textContent = 'Change Password';
        changeBtn.onclick = function () { var v = validate(); if (v) { closeDialog(); resolve(v); } };

        footer.appendChild(cancelBtn);
        footer.appendChild(changeBtn);
        document.body.appendChild(overlay);
        currentDialog = overlay;
        setTimeout(function () { oldPw.focus(); }, 50);

        var handleKeydown = function (e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(null); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); var v = validate(); if (v) { document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(v); } }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(null); } });
    });
}

/**
 * Show recovery key dialog (display-only, with copy button).
 * @param {string} recoveryKey
 * @returns {Promise<void>}
 */
function showRecoveryKeyDialog(recoveryKey) {
    return new Promise(function (resolve) {
        if (currentDialog) { currentDialog.remove(); }

        var overlay = createDialogBase({ title: 'Recovery Key', message: 'Save this recovery key in a safe place. You will need it if you forget your master password. It will NOT be shown again.', type: 'warning', icon: '\uD83D\uDDDD\uFE0F' });
        var body = overlay.querySelector('.custom-dialog-body');
        var footer = overlay.querySelector('.custom-dialog-footer');

        var keyBox = document.createElement('div');
        keyBox.style.cssText = 'background:#f5f5f5;border:2px solid #e0e0e0;border-radius:6px;padding:12px;margin-top:12px;font-family:monospace;font-size:16px;text-align:center;letter-spacing:1px;word-break:break-all;user-select:all;';
        keyBox.textContent = recoveryKey;
        body.appendChild(keyBox);

        var copyBtn = document.createElement('button');
        copyBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        copyBtn.textContent = 'Copy to Clipboard';
        copyBtn.style.cssText = 'margin-top:8px;width:100%;';
        copyBtn.onclick = function () {
            navigator.clipboard.writeText(recoveryKey).then(function () {
                copyBtn.textContent = 'Copied!';
                setTimeout(function () { copyBtn.textContent = 'Copy to Clipboard'; }, 2000);
            });
        };
        body.appendChild(copyBtn);

        var checkLabel = document.createElement('label');
        checkLabel.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:12px;font-size:13px;color:#555;cursor:pointer;';
        var checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkLabel.appendChild(checkbox);
        checkLabel.appendChild(document.createTextNode('I have saved this recovery key'));
        body.appendChild(checkLabel);

        var doneBtn = document.createElement('button');
        doneBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        doneBtn.textContent = 'Done';
        doneBtn.disabled = true;
        doneBtn.style.opacity = '0.5';
        doneBtn.onclick = function () { closeDialog(); resolve(); };

        checkbox.onchange = function () {
            doneBtn.disabled = !checkbox.checked;
            doneBtn.style.opacity = checkbox.checked ? '1' : '0.5';
        };

        footer.appendChild(doneBtn);
        document.body.appendChild(overlay);
        currentDialog = overlay;

        // No Escape/Enter shortcut — user must check the box and click Done
        var handleKeydown = function (e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); }
            if (e.key === 'Enter' && !doneBtn.disabled) { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(); }
        };
        document.addEventListener('keydown', handleKeydown);
        // No click-outside dismiss for this critical dialog
    });
}

/**
 * Show vault delete confirmation dialog (danger-styled).
 * @param {string} vaultName
 * @returns {Promise<string|null>} Password if confirmed, null if cancelled
 */
function showVaultDeleteConfirmDialog(vaultName) {
    return new Promise(function (resolve) {
        if (currentDialog) { currentDialog.remove(); }

        var overlay = createDialogBase({
            title: 'Delete Vault',
            message: 'This will permanently delete vault "' + vaultName + '" and ALL its files. This cannot be undone.\n\nType the vault name to confirm:',
            type: 'danger',
            icon: '\u26A0\uFE0F'
        });
        var body = overlay.querySelector('.custom-dialog-body');
        var footer = overlay.querySelector('.custom-dialog-footer');

        var nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'custom-dialog-input';
        nameInput.placeholder = 'Type "' + vaultName + '" to confirm';
        nameInput.style.marginTop = '10px';
        body.appendChild(nameInput);

        var pwInput = document.createElement('input');
        pwInput.type = 'password';
        pwInput.className = 'custom-dialog-input';
        pwInput.placeholder = 'Enter master password';
        pwInput.style.marginTop = '8px';
        body.appendChild(pwInput);

        var errMsg = document.createElement('p');
        errMsg.style.cssText = 'color:#f44336;font-size:12px;margin:8px 0 0;min-height:16px;';
        body.appendChild(errMsg);

        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onclick = function () { closeDialog(); resolve(null); };

        var deleteBtn = document.createElement('button');
        deleteBtn.className = 'custom-dialog-btn custom-dialog-btn-danger';
        deleteBtn.textContent = 'Delete Vault';
        deleteBtn.onclick = function () {
            if (nameInput.value.trim() !== vaultName) { errMsg.textContent = 'Vault name does not match.'; return; }
            if (!pwInput.value) { errMsg.textContent = 'Password is required.'; return; }
            closeDialog(); resolve(pwInput.value);
        };

        footer.appendChild(cancelBtn);
        footer.appendChild(deleteBtn);
        document.body.appendChild(overlay);
        currentDialog = overlay;
        setTimeout(function () { nameInput.focus(); }, 50);

        var handleKeydown = function (e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(null); }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); closeDialog(); resolve(null); } });
    });
}

// Expose functions globally
window.showCustomAlert = showCustomAlert;
window.showCustomConfirm = showCustomConfirm;
window.showCustomPrompt = showCustomPrompt;
window.showSaveOptionsDialog = showSaveOptionsDialog;
window.showLoadOptionsDialog = showLoadOptionsDialog;
window.resetSaveLoadPreferences = resetSaveLoadPreferences;
window.showSaveDestinationDialog = showSaveDestinationDialog;
window.showLoadSourceDialog = showLoadSourceDialog;
window.showStorageDialog = showStorageDialog;
window.showServerSaveDialog = showServerSaveDialog;
window.showServerOpenDialog = showServerOpenDialog;
window.showServerDirectoryDialog = showServerDirectoryDialog;
window.resetSaveDestinationPreference = resetSaveDestinationPreference;
window.silentServerSave = silentServerSave;
window.recordRecentDocument = recordRecentDocument;
window.getRecentDocuments = getRecentDocuments;
window.removeRecentDocument = removeRecentDocument;
window.recordRecentServerDocument = recordRecentServerDocument;
window.getRecentServerDocuments = getRecentServerDocuments;
window.removeRecentServerDocument = removeRecentServerDocument;
window.saveFileLocally = saveFileLocally;
window.showVfsSaveDialog = showVfsSaveDialog;
window.showVfsOpenDialog = showVfsOpenDialog;
window.showVfsDirectoryDialog = showVfsDirectoryDialog;
window.silentVfsSave = silentVfsSave;
window.showAppFileSaveSelector = showAppFileSaveSelector;
window.showAppFileOpenSelector = showAppFileOpenSelector;
window.showFileUploadPicker = showFileUploadPicker;
// Vault dialogs
window.showVaultSetupDialog = showVaultSetupDialog;
window.showVaultUnlockDialog = showVaultUnlockDialog;
window.showChangePasswordDialog = showChangePasswordDialog;
window.showRecoveryKeyDialog = showRecoveryKeyDialog;
window.showVaultDeleteConfirmDialog = showVaultDeleteConfirmDialog;

// --- Phase 2: Vault sync dialogs ---

/**
 * Simple password prompt dialog for vault operations.
 * @param {string} [title] Dialog title
 * @returns {Promise<string|null>} Password or null if cancelled
 */
function showVaultPasswordDialog(title) {
    return new Promise(function (resolve) {
        if (currentDialog) { currentDialog.remove(); }

        var overlay = createDialogBase({
            title: title || 'Vault Password',
            message: 'Enter vault password:',
            type: 'warning',
            icon: '\uD83D\uDD12'
        });
        var body = overlay.querySelector('.custom-dialog-body');
        var footer = overlay.querySelector('.custom-dialog-footer');
        var resolved = false;

        function done(val) {
            if (resolved) return;
            resolved = true;
            closeDialog();
            resolve(val);
        }

        var pwInput = document.createElement('input');
        pwInput.type = 'password';
        pwInput.className = 'custom-dialog-input';
        pwInput.placeholder = 'Password';
        pwInput.style.marginTop = '10px';
        body.appendChild(pwInput);

        var okBtn = document.createElement('button');
        okBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        okBtn.textContent = 'OK';
        okBtn.onclick = function () { done(pwInput.value || null); };
        footer.appendChild(okBtn);

        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onclick = function () { done(null); };
        footer.appendChild(cancelBtn);

        pwInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') okBtn.click();
            if (e.key === 'Escape') cancelBtn.click();
        });

        document.body.appendChild(overlay);
        currentDialog = overlay;
        requestAnimationFrame(function () { overlay.classList.add('show'); pwInput.focus(); });
    });
}
window.showVaultPasswordDialog = showVaultPasswordDialog;

/**
 * Dialog to select a remote vault to pull/restore.
 * @param {Array<{vaultId, name, fileCount, lastPush}>} remoteVaults
 * @returns {Promise<{vaultId, name}|null>}
 */
function showVaultPullDialog(remoteVaults) {
    return new Promise(function (resolve) {
        if (currentDialog) { currentDialog.remove(); }

        var overlay = createDialogBase({
            title: 'Restore from Server',
            message: 'Select a vault to restore:',
            type: 'info',
            icon: '\u2601\uFE0F'
        });
        var body = overlay.querySelector('.custom-dialog-body');
        var footer = overlay.querySelector('.custom-dialog-footer');
        var resolved = false;

        function done(val) {
            if (resolved) return;
            resolved = true;
            closeDialog();
            resolve(val);
        }

        var listDiv = document.createElement('div');
        listDiv.style.cssText = 'max-height:200px;overflow-y:auto;margin-top:10px;';

        var selectedIdx = -1;
        var items = [];

        for (var i = 0; i < remoteVaults.length; i++) {
            (function (idx) {
                var v = remoteVaults[idx];
                var item = document.createElement('div');
                item.style.cssText = 'padding:8px 10px;cursor:pointer;border:1px solid #444;border-radius:4px;margin-bottom:4px;background:#1a1a1a;';
                var lastSync = v.lastPush ? new Date(v.lastPush).toLocaleString() : 'Unknown';
                item.innerHTML = '<strong>' + (v.name || v.vaultId) + '</strong><br>' +
                    '<small style="color:#aaa;">' + v.fileCount + ' files &bull; Last sync: ' + lastSync + '</small>';
                item.onclick = function () {
                    for (var j = 0; j < items.length; j++) {
                        items[j].style.borderColor = '#444';
                        items[j].style.background = '#1a1a1a';
                    }
                    item.style.borderColor = '#4CAF50';
                    item.style.background = '#2a3a2a';
                    selectedIdx = idx;
                };
                items.push(item);
                listDiv.appendChild(item);
            })(i);
        }
        body.appendChild(listDiv);

        var okBtn = document.createElement('button');
        okBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        okBtn.textContent = 'Restore';
        okBtn.onclick = function () {
            if (selectedIdx < 0) return;
            var v = remoteVaults[selectedIdx];
            done({ vaultId: v.vaultId, name: v.name });
        };
        footer.appendChild(okBtn);

        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onclick = function () { done(null); };
        footer.appendChild(cancelBtn);

        document.body.appendChild(overlay);
        currentDialog = overlay;
        requestAnimationFrame(function () { overlay.classList.add('show'); });
    });
}
window.showVaultPullDialog = showVaultPullDialog;

/**
 * Progress dialog for sync operations.
 * @param {string} title
 * @returns {{update: function(current, total, name), close: function}}
 */
function showSyncProgressDialog(title) {
    var overlay = document.createElement('div');
    overlay.className = 'custom-dialog-overlay';
    overlay.innerHTML =
        '<div class="custom-dialog" style="min-width:280px;">' +
            '<div class="custom-dialog-header">' +
                '<span class="custom-dialog-icon">\uD83D\uDD04</span>' +
                '<h3 class="custom-dialog-title">' + (title || 'Syncing...') + '</h3>' +
            '</div>' +
            '<div class="custom-dialog-body">' +
                '<div style="margin:10px 0;">' +
                    '<div style="background:#333;border-radius:4px;height:20px;overflow:hidden;">' +
                        '<div class="sync-progress-bar" style="background:#4CAF50;height:100%;width:0%;transition:width 0.3s;"></div>' +
                    '</div>' +
                    '<p class="sync-progress-text" style="font-size:12px;color:#aaa;margin-top:6px;">Preparing...</p>' +
                '</div>' +
            '</div>' +
        '</div>';
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('show'); });

    var bar = overlay.querySelector('.sync-progress-bar');
    var text = overlay.querySelector('.sync-progress-text');

    return {
        update: function (current, total, name) {
            var pct = total > 0 ? Math.round((current / total) * 100) : 0;
            if (bar) bar.style.width = pct + '%';
            if (text) text.textContent = current + ' / ' + total + (name ? ' — ' + name : '');
        },
        close: function () {
            overlay.classList.remove('show');
            setTimeout(function () { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 300);
        }
    };
}
window.showSyncProgressDialog = showSyncProgressDialog;

/**
 * Version History dialog: show previous versions of a VFS file.
 * @param {string} filePath - The VFS path of the file
 * @param {Array} versions - Array of version objects from virtualFS.getVersions()
 * @param {function} [onRestore] - Callback after restoring a version
 */
function showVersionHistoryDialog(filePath, versions, onRestore) {
    return new Promise(function (resolve) {
        var fileName = filePath.split('/').pop() || filePath;
        var overlay = document.createElement('div');
        overlay.className = 'custom-dialog-overlay';

        function formatSize(bytes) {
            if (bytes < 1024) return bytes + ' B';
            if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
            return (bytes / 1048576).toFixed(1) + ' MB';
        }

        function formatDate(ts) {
            var d = new Date(ts);
            return d.toLocaleDateString() + ' ' + d.toLocaleTimeString();
        }

        function done() {
            overlay.classList.remove('show');
            setTimeout(function () { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 300);
            resolve();
        }

        var html =
            '<div class="custom-dialog" style="min-width:380px;max-width:500px;">' +
                '<div class="custom-dialog-header">' +
                    '<span class="custom-dialog-icon">\uD83D\uDCC4</span>' +
                    '<h3 class="custom-dialog-title">Version History</h3>' +
                '</div>' +
                '<div class="custom-dialog-body">' +
                    '<p style="color:#ccc;font-size:13px;margin-bottom:10px;">' + fileName + ' \u2014 ' + versions.length + ' version(s)</p>' +
                    '<div class="version-history-list" style="max-height:300px;overflow-y:auto;"></div>' +
                '</div>' +
                '<div class="custom-dialog-footer">' +
                    '<button class="custom-dialog-btn custom-dialog-btn-secondary version-close-btn">Close</button>' +
                '</div>' +
            '</div>';
        overlay.innerHTML = html;

        var listDiv = overlay.querySelector('.version-history-list');
        for (var i = 0; i < versions.length; i++) {
            (function (idx) {
                var v = versions[idx];
                var item = document.createElement('div');
                item.style.cssText = 'padding:8px 10px;margin-bottom:6px;background:#1a1a1a;border:1px solid #444;border-radius:4px;display:flex;justify-content:space-between;align-items:center;';
                var infoDiv = document.createElement('div');
                infoDiv.innerHTML =
                    '<div style="color:#eee;font-size:13px;">' + formatDate(v.timestamp) + '</div>' +
                    '<div style="color:#888;font-size:11px;">' + formatSize(v.size) + (v.isEncrypted ? ' \uD83D\uDD12' : '') + '</div>';
                item.appendChild(infoDiv);

                var btnDiv = document.createElement('div');
                btnDiv.style.cssText = 'display:flex;gap:6px;';

                var restoreBtn = document.createElement('button');
                restoreBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
                restoreBtn.style.cssText = 'padding:3px 10px;font-size:12px;';
                restoreBtn.textContent = 'Restore';
                restoreBtn.onclick = async function () {
                    try {
                        var version = await window.virtualFS.restoreVersion(v.id);
                        if (!version) return;
                        // Write the old version data back to the file
                        await window.virtualFS.write(filePath, version.data, 'system', version.mimeType);
                        if (window.showExperienceNotification) {
                            window.showExperienceNotification('Restored version from ' + formatDate(v.timestamp), '#4CAF50', 'white', 2500);
                        }
                        done();
                        if (onRestore) onRestore();
                    } catch (err) {
                        if (window.showExperienceNotification) {
                            window.showExperienceNotification('Restore error: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                };
                btnDiv.appendChild(restoreBtn);

                var delBtn = document.createElement('button');
                delBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
                delBtn.style.cssText = 'padding:3px 8px;font-size:12px;';
                delBtn.textContent = '\u2716';
                delBtn.title = 'Delete this version';
                delBtn.onclick = async function () {
                    try {
                        await window.virtualFS.deleteVersion(v.id);
                        item.parentNode.removeChild(item);
                        versions.splice(idx, 1);
                        // Update count
                        var countEl = overlay.querySelector('.custom-dialog-body p');
                        if (countEl) countEl.textContent = fileName + ' \u2014 ' + versions.length + ' version(s)';
                        if (versions.length === 0) done();
                    } catch (err) {
                        if (window.showExperienceNotification) {
                            window.showExperienceNotification('Delete version error: ' + err.message, '#f44336', 'white', 3000);
                        }
                    }
                };
                btnDiv.appendChild(delBtn);

                item.appendChild(btnDiv);
                listDiv.appendChild(item);
            })(i);
        }

        overlay.querySelector('.version-close-btn').onclick = done;
        overlay.onclick = function (e) { if (e.target === overlay) done(); };

        document.body.appendChild(overlay);
        requestAnimationFrame(function () { overlay.classList.add('show'); });
    });
}
window.showVersionHistoryDialog = showVersionHistoryDialog;

// --- Phase 3: Shared Vault Dialogs ---

/**
 * Show vault share dialog (create invite bundle).
 * Owner enters a passphrase and selects a role; the invite string is shown for copying.
 * @param {string} vaultId
 * @param {string} vaultName
 * @returns {Promise<void>}
 */
function showVaultShareDialog(vaultId, vaultName) {
    return new Promise(function (resolve) {
        if (currentDialog) { currentDialog.remove(); }

        var overlay = createDialogBase({
            title: 'Share Vault',
            message: 'Create an invite for "' + (vaultName || 'vault') + '". The recipient will need the passphrase you set here.',
            type: 'info',
            icon: '\uD83D\uDD17'
        });
        var body = overlay.querySelector('.custom-dialog-body');
        var footer = overlay.querySelector('.custom-dialog-footer');

        var passInput = document.createElement('input');
        passInput.type = 'text';
        passInput.className = 'custom-dialog-input';
        passInput.placeholder = 'Shared passphrase (min 4 chars)';
        passInput.style.marginTop = '10px';
        body.appendChild(passInput);

        var roleSelect = document.createElement('select');
        roleSelect.className = 'custom-dialog-input';
        roleSelect.style.marginTop = '8px';
        roleSelect.innerHTML = '<option value="editor">Editor (read + write)</option><option value="viewer">Viewer (read only)</option>';
        body.appendChild(roleSelect);

        var errMsg = document.createElement('p');
        errMsg.style.cssText = 'color:#f44336;font-size:12px;margin:8px 0 0;min-height:16px;';
        body.appendChild(errMsg);

        // Invite output area (hidden initially)
        var inviteArea = document.createElement('div');
        inviteArea.style.cssText = 'display:none;margin-top:12px;';
        var inviteLabel = document.createElement('p');
        inviteLabel.style.cssText = 'color:#aaa;font-size:12px;margin-bottom:4px;';
        inviteLabel.textContent = 'Share this invite code with the recipient:';
        inviteArea.appendChild(inviteLabel);
        var inviteBox = document.createElement('textarea');
        inviteBox.className = 'custom-dialog-input';
        inviteBox.style.cssText = 'height:80px;font-family:monospace;font-size:11px;resize:vertical;';
        inviteBox.readOnly = true;
        inviteArea.appendChild(inviteBox);
        var copyBtn = document.createElement('button');
        copyBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        copyBtn.style.cssText = 'margin-top:6px;width:100%;';
        copyBtn.textContent = 'Copy to Clipboard';
        copyBtn.onclick = function () {
            navigator.clipboard.writeText(inviteBox.value).then(function () {
                copyBtn.textContent = 'Copied!';
                setTimeout(function () { copyBtn.textContent = 'Copy to Clipboard'; }, 2000);
            });
        };
        inviteArea.appendChild(copyBtn);
        body.appendChild(inviteArea);

        function doClose() { closeDialog(); resolve(); }

        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onclick = doClose;

        var genBtn = document.createElement('button');
        genBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        genBtn.textContent = 'Generate Invite';
        genBtn.onclick = async function () {
            var pass = passInput.value.trim();
            if (pass.length < 4) { errMsg.textContent = 'Passphrase must be at least 4 characters.'; return; }
            errMsg.textContent = '';
            genBtn.textContent = 'Generating...';
            genBtn.disabled = true;
            try {
                var bundle = await window.vaultManager.createVaultInvite(vaultId, pass, roleSelect.value);
                inviteBox.value = bundle;
                inviteArea.style.display = 'block';
                genBtn.style.display = 'none';
                passInput.disabled = true;
                roleSelect.disabled = true;
                cancelBtn.textContent = 'Done';
            } catch (err) {
                errMsg.textContent = 'Error: ' + err.message;
                genBtn.textContent = 'Generate Invite';
                genBtn.disabled = false;
            }
        };

        footer.appendChild(cancelBtn);
        footer.appendChild(genBtn);
        document.body.appendChild(overlay);
        currentDialog = overlay;
        setTimeout(function () { passInput.focus(); }, 50);

        var handleKeydown = function (e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doClose(); }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); doClose(); } });
    });
}
window.showVaultShareDialog = showVaultShareDialog;

/**
 * Show vault import dialog (import shared vault invite).
 * User pastes the invite code, enters the shared passphrase and their own vault password.
 * @returns {Promise<{vaultId, name}|null>}
 */
function showVaultImportShareDialog() {
    return new Promise(function (resolve) {
        if (currentDialog) { currentDialog.remove(); }

        var overlay = createDialogBase({
            title: 'Import Shared Vault',
            message: 'Paste the invite code and enter the shared passphrase to join a vault.',
            type: 'info',
            icon: '\uD83D\uDCE5'
        });
        var body = overlay.querySelector('.custom-dialog-body');
        var footer = overlay.querySelector('.custom-dialog-footer');

        var inviteInput = document.createElement('textarea');
        inviteInput.className = 'custom-dialog-input';
        inviteInput.style.cssText = 'height:60px;font-family:monospace;font-size:11px;margin-top:10px;resize:vertical;';
        inviteInput.placeholder = 'Paste invite code here...';
        body.appendChild(inviteInput);

        var passInput = document.createElement('input');
        passInput.type = 'text';
        passInput.className = 'custom-dialog-input';
        passInput.placeholder = 'Shared passphrase';
        passInput.style.marginTop = '8px';
        body.appendChild(passInput);

        var ownPwInput = document.createElement('input');
        ownPwInput.type = 'password';
        ownPwInput.className = 'custom-dialog-input';
        ownPwInput.placeholder = 'Your vault master password';
        ownPwInput.style.marginTop = '8px';
        body.appendChild(ownPwInput);

        var errMsg = document.createElement('p');
        errMsg.style.cssText = 'color:#f44336;font-size:12px;margin:8px 0 0;min-height:16px;';
        body.appendChild(errMsg);

        function doClose(val) { closeDialog(); resolve(val); }

        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onclick = function () { doClose(null); };

        var importBtn = document.createElement('button');
        importBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        importBtn.textContent = 'Import Vault';
        importBtn.onclick = async function () {
            var code = inviteInput.value.trim();
            var pass = passInput.value.trim();
            var ownPw = ownPwInput.value;
            if (!code) { errMsg.textContent = 'Please paste the invite code.'; return; }
            if (!pass) { errMsg.textContent = 'Please enter the shared passphrase.'; return; }
            if (!ownPw) { errMsg.textContent = 'Please enter your vault master password.'; return; }
            errMsg.textContent = '';
            importBtn.textContent = 'Importing...';
            importBtn.disabled = true;
            try {
                var result = await window.vaultManager.importVaultInvite(code, pass, ownPw);
                if (window.showExperienceNotification) {
                    window.showExperienceNotification('Vault "' + (result.name || result.vaultId) + '" imported!', '#4CAF50', 'white', 2500);
                }
                doClose(result);
            } catch (err) {
                errMsg.textContent = 'Error: ' + err.message;
                importBtn.textContent = 'Import Vault';
                importBtn.disabled = false;
            }
        };

        footer.appendChild(cancelBtn);
        footer.appendChild(importBtn);
        document.body.appendChild(overlay);
        currentDialog = overlay;
        setTimeout(function () { inviteInput.focus(); }, 50);

        var handleKeydown = function (e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doClose(null); }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); doClose(null); } });
    });
}
window.showVaultImportShareDialog = showVaultImportShareDialog;

/**
 * Show vault access management dialog (list shared users, revoke access).
 * @param {string} vaultId
 * @param {string} vaultName
 * @returns {Promise<void>}
 */
function showVaultAccessDialog(vaultId, vaultName) {
    return new Promise(function (resolve) {
        if (currentDialog) { currentDialog.remove(); }

        var overlay = createDialogBase({
            title: 'Manage Access',
            message: 'Users with access to "' + (vaultName || 'vault') + '":',
            type: 'info',
            icon: '\uD83D\uDC65'
        });
        var body = overlay.querySelector('.custom-dialog-body');
        var footer = overlay.querySelector('.custom-dialog-footer');

        var listDiv = document.createElement('div');
        listDiv.style.cssText = 'max-height:250px;overflow-y:auto;margin-top:10px;';
        body.appendChild(listDiv);

        function doClose() { closeDialog(); resolve(); }

        async function renderUsers() {
            listDiv.innerHTML = '<div style="color:#aaa;font-size:12px;">Loading...</div>';
            try {
                var vault = await window.virtualFS.getVault(vaultId);
                if (!vault) { listDiv.innerHTML = '<div style="color:#f44336;">Vault not found.</div>'; return; }

                listDiv.innerHTML = '';

                // Owner row
                var ownerItem = document.createElement('div');
                ownerItem.style.cssText = 'padding:8px 10px;margin-bottom:4px;background:#1a1a1a;border:1px solid #444;border-radius:4px;display:flex;justify-content:space-between;align-items:center;';
                ownerItem.innerHTML = '<div><span style="color:#eee;">' + (vault.ownerUsername || 'you') + '</span><br><small style="color:#4CAF50;">Owner</small></div>';
                listDiv.appendChild(ownerItem);

                // Shared users
                var shared = vault.sharedWith || [];
                for (var i = 0; i < shared.length; i++) {
                    (function (idx) {
                        var s = shared[idx];
                        var item = document.createElement('div');
                        item.style.cssText = 'padding:8px 10px;margin-bottom:4px;background:#1a1a1a;border:1px solid #444;border-radius:4px;display:flex;justify-content:space-between;align-items:center;';

                        var infoDiv = document.createElement('div');
                        var roleColor = s.role === 'editor' ? '#2196F3' : '#FF9800';
                        infoDiv.innerHTML = '<span style="color:#eee;">' + s.username + '</span><br>' +
                            '<small style="color:' + roleColor + ';">' + (s.role === 'editor' ? 'Editor' : 'Viewer') + '</small>' +
                            '<small style="color:#666;margin-left:8px;">Added ' + new Date(s.addedAt).toLocaleDateString() + '</small>';
                        item.appendChild(infoDiv);

                        var revokeBtn = document.createElement('button');
                        revokeBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
                        revokeBtn.style.cssText = 'padding:3px 10px;font-size:12px;';
                        revokeBtn.textContent = 'Revoke';
                        revokeBtn.onclick = async function () {
                            try {
                                await window.vaultManager.revokeAccess(vaultId, s.username);
                                if (window.showExperienceNotification) {
                                    window.showExperienceNotification('Access revoked for ' + s.username, '#4CAF50', 'white', 2200);
                                }
                                renderUsers();
                            } catch (err) {
                                if (window.showExperienceNotification) {
                                    window.showExperienceNotification('Revoke error: ' + err.message, '#f44336', 'white', 3000);
                                }
                            }
                        };
                        item.appendChild(revokeBtn);

                        listDiv.appendChild(item);
                    })(i);
                }

                if (shared.length === 0) {
                    var noUsers = document.createElement('div');
                    noUsers.style.cssText = 'color:#888;font-size:13px;padding:8px;text-align:center;';
                    noUsers.textContent = 'No shared users yet. Use "Share Vault" to create an invite.';
                    listDiv.appendChild(noUsers);
                }
            } catch (err) {
                listDiv.innerHTML = '<div style="color:#f44336;font-size:12px;">Error: ' + err.message + '</div>';
            }
        }

        var closeBtn = document.createElement('button');
        closeBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
        closeBtn.textContent = 'Close';
        closeBtn.onclick = doClose;
        footer.appendChild(closeBtn);

        document.body.appendChild(overlay);
        currentDialog = overlay;
        renderUsers();

        var handleKeydown = function (e) {
            if (currentDialog !== overlay) { document.removeEventListener('keydown', handleKeydown); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.removeEventListener('keydown', handleKeydown); doClose(); }
        };
        document.addEventListener('keydown', handleKeydown);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) { document.removeEventListener('keydown', handleKeydown); doClose(); } });
    });
}
window.showVaultAccessDialog = showVaultAccessDialog;



