// ===== SYSTEM SELECTION MODULE (222 APP-FIRST SHIM) =====
(function () {
    'use strict';

    const DEFAULT_SYSTEM = 'coc-4e';
    const GENERAL_SYSTEM = 'vellumos-general';
    const LAST_VTT_SYSTEM_KEY = 'vellumos_last_vtt_system';

    const SYSTEM_COVER_IMAGES = {
        'sw-ksp': 'icons/sw-ksp/logo.svg'
    };

    const normalizeSystemId = (systemId) => {
        if (!systemId) return systemId;
        if (systemId === 'coc4e') return 'coc-4e';
        if (systemId === 'coc-7e' || systemId === 'coc7e') return 'coc-7e-1920';
        return systemId;
    };

    function isGeneralDeploymentProfile() {
        return typeof window.isVellumFeatureEnabled === 'function'
            && !window.isVellumFeatureEnabled('vtt');
    }

    function getSelectedSystem() {
        return appStorage.getItem('coc_selected_system') || null;
    }

    function setSelectedSystem(systemId) {
        appStorage.setItem('coc_selected_system', normalizeSystemId(systemId));
    }

    function updateDesktopBackground(systemId) {
        const backgroundEl = document.getElementById('desktopBackground');
        if (!backgroundEl) return;
        const coverUrl = SYSTEM_COVER_IMAGES[systemId];
        if (coverUrl) {
            backgroundEl.style.backgroundImage = `url('${coverUrl}')`;
        } else {
            // 222 app-first: non-SW systems should not force sheet-art wallpaper.
            backgroundEl.style.backgroundImage = 'none';
        }
    }

    function applySystemClass(systemId) {
        if (!document.body) return;
        const systemClasses = Array.from(document.body.classList).filter(c => c.indexOf('system-') === 0);
        systemClasses.forEach(c => document.body.classList.remove(c));
        document.body.classList.add('system-' + systemId);
    }

    function showSystemSelection(reason) {
        console.info('[SystemSelection] UI disabled in 222', reason || 'change');
    }

    function hideSystemSelection() {
        const selectionScreen = document.getElementById('systemSelectionScreen');
        if (selectionScreen) selectionScreen.style.display = 'none';
    }

    function disableLegacyEmbeddedSheets() {
        const legacyIds = [
            'sheetContainerFront',
            'sheetContainerBack',
            'sheetContainerMonster',
            'wizardSidebar'
        ];
        legacyIds.forEach((id) => {
            const el = document.getElementById(id);
            if (!el) return;
            // Remove from DOM so legacy app.js paths cannot re-open them.
            if (el.parentNode) {
                el.parentNode.removeChild(el);
            } else {
                el.style.display = 'none';
                el.classList.remove('open', 'active', 'panel-maximized');
            }
        });
    }

    async function initializeSystem(systemId) {
        const normalized = normalizeSystemId(systemId)
            || (isGeneralDeploymentProfile() ? GENERAL_SYSTEM : DEFAULT_SYSTEM);
        applySystemClass(normalized);
        updateDesktopBackground(normalized);
        window.currentSystem = normalized;
    }

    async function selectSystem(systemId) {
        const normalized = isGeneralDeploymentProfile()
            ? GENERAL_SYSTEM
            : (normalizeSystemId(systemId) || DEFAULT_SYSTEM);
        setSelectedSystem(normalized);
        hideSystemSelection();
        await initializeSystem(normalized);
    }

    function createNewCharacterForSystem(systemId) {
        const normalized = normalizeSystemId(systemId) || DEFAULT_SYSTEM;
        if (typeof window.createNewCharacter === 'function') {
            return window.createNewCharacter(normalized);
        }
        return null;
    }

    // Compatibility stubs for legacy callers (app-first mode)
    function loadSystemCSS() { return Promise.resolve(); }
    function unloadSystemCSS() { }
    function loadSystemEquipment() { }
    function getSheetFolderName(systemId) { return normalizeSystemId(systemId) || DEFAULT_SYSTEM; }
    function hasDynamicSheets() { return false; }
    function loadSystemSheet() { return Promise.resolve(true); }
    function initializeSheetEventListeners() { }
    function updateOccupationList() { }
    function resetSheetLoadingFlags() { }

    window.systemInitializationComplete = false;
    window.systemInitializationPromise = null;

    async function waitForStartupLoginIdentity() {
        try {
            if (window.loginManager && typeof window.loginManager.initializeStartup === 'function') {
                return await window.loginManager.initializeStartup();
            }
            if (typeof window.initializeLoginStartupSafe === 'function') {
                return await window.initializeLoginStartupSafe();
            }
        } catch (loginError) {
            console.warn('[Rooms] Startup login identity could not be resolved:', loginError);
        }
        return null;
    }

    async function checkSystemSelection() {
        let urlSystem = null;
        let urlRoom = null;
        let urlRoomManifest = null;
        try {
            const params = new URLSearchParams(window.location.search);
            urlSystem = params.get('system') || null;
            urlRoom = params.get('room') || null;
            urlRoomManifest =
                params.get('room_manifest') ||
                params.get('roomManifest') ||
                params.get('room-manifest') ||
                null;
            if (!urlSystem && window.location.hash && window.location.hash.length > 1) {
                urlSystem = window.location.hash.substring(1);
            }
        } catch (e) { }

        if (window.VellumDeploymentProfileReady) {
            try {
                await window.VellumDeploymentProfileReady;
            } catch (profileError) {
                console.warn('[SystemSelection] Deployment profile could not be resolved:', profileError);
            }
        }

        // Room files and installed apps are scoped to the authenticated storage
        // owner. Resolve that identity before a first-time manifest can be saved.
        await waitForStartupLoginIdentity();

        const generalProfile = isGeneralDeploymentProfile();
        const storedSystem = normalizeSystemId(getSelectedSystem() || '');
        let selectedSystem;
        if (generalProfile) {
            if (storedSystem && storedSystem !== GENERAL_SYSTEM) {
                appStorage.setItem(LAST_VTT_SYSTEM_KEY, storedSystem);
            }
            selectedSystem = GENERAL_SYSTEM;
        } else {
            const restoredSystem = storedSystem === GENERAL_SYSTEM
                ? normalizeSystemId(appStorage.getItem(LAST_VTT_SYSTEM_KEY) || '')
                : storedSystem;
            selectedSystem = normalizeSystemId(urlSystem || restoredSystem || DEFAULT_SYSTEM);
        }
        let resolvedRoom = null;

        if (window.rooms && typeof window.rooms.resolveInitialRoom === 'function') {
            try {
                resolvedRoom = await window.rooms.resolveInitialRoom({
                    roomId: urlRoom || '',
                    roomManifestUrl: urlRoomManifest || '',
                    readFromUrl: !urlRoom && !urlRoomManifest,
                    preferInstalledManifest: true,
                    revalidateManifest: !!urlRoomManifest,
                    skipEvent: true
                });
                if (!generalProfile && resolvedRoom && resolvedRoom.compatSystemId) {
                    selectedSystem = normalizeSystemId(resolvedRoom.compatSystemId) || selectedSystem;
                }
                if (resolvedRoom && resolvedRoom.id) {
                    window.currentRoomId = resolvedRoom.id;
                }
            } catch (roomError) {
                console.warn('[Rooms] Initial room resolution failed:', roomError);
            }
        }

        setSelectedSystem(selectedSystem);
        hideSystemSelection();

        window.systemInitializationPromise = initializeSystem(selectedSystem)
            .then(() => {
                window.systemInitializationComplete = true;
                window.dispatchEvent(new CustomEvent('systemInitialized', {
                    detail: {
                        system: selectedSystem,
                        roomId: resolvedRoom ? resolvedRoom.id : null
                    }
                }));
            })
            .catch((err) => {
                console.error('System initialization failed:', err);
                window.systemInitializationComplete = true;
                window.dispatchEvent(new CustomEvent('systemInitialized', {
                    detail: {
                        system: selectedSystem,
                        roomId: resolvedRoom ? resolvedRoom.id : null,
                        error: err
                    }
                }));
            });

        await window.systemInitializationPromise;

        // Room theme/branding can be resolved before system init; re-apply after init
        // so system background defaults do not overwrite room appearance.
        if (resolvedRoom) {
            var roomThemeToApply = resolvedRoom.theme || null;
            if (window.rooms && typeof window.rooms.getNormalizedThemeForRoomApply === 'function') {
                roomThemeToApply = window.rooms.getNormalizedThemeForRoomApply(resolvedRoom) || roomThemeToApply;
            }
            var applyResolvedRoomThemeAfterSystemInit = function () {
                try {
                    if (roomThemeToApply && typeof window.applyThemeSettingsFromRoom === 'function') {
                        window.applyThemeSettingsFromRoom(roomThemeToApply);
                    }
                } catch (roomThemeErr) {
                    console.warn('[Rooms] Post-init theme reapply failed:', roomThemeErr);
                }
            };
            applyResolvedRoomThemeAfterSystemInit();
            setTimeout(applyResolvedRoomThemeAfterSystemInit, 300);
            setTimeout(applyResolvedRoomThemeAfterSystemInit, 1400);
            try {
                if (typeof window.reloadDesktopIconsForSystem === 'function') {
                    window.reloadDesktopIconsForSystem();
                }
            } catch (roomIconsErr) {
                console.warn('[Rooms] Post-init desktop icon refresh failed:', roomIconsErr);
            }
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        disableLegacyEmbeddedSheets();
        checkSystemSelection();
        if (typeof initializeHouseRulesPanel === 'function') {
            initializeHouseRulesPanel();
        }
    });

    window.getSelectedSystem = getSelectedSystem;
    window.setSelectedSystem = setSelectedSystem;
    window.showSystemSelection = showSystemSelection;
    window.hideSystemSelection = hideSystemSelection;
    window.selectSystem = selectSystem;
    window.createNewCharacterForSystem = createNewCharacterForSystem;
    window.loadSystemCSS = loadSystemCSS;
    window.unloadSystemCSS = unloadSystemCSS;
    window.loadSystemEquipment = loadSystemEquipment;
    window.getSheetFolderName = getSheetFolderName;
    window.hasDynamicSheets = hasDynamicSheets;
    window.loadSystemSheet = loadSystemSheet;
    window.initializeSheetEventListeners = initializeSheetEventListeners;
    window.initializeSystem = initializeSystem;
    window.updateOccupationList = updateOccupationList;
    window.checkSystemSelection = checkSystemSelection;
    window.resetSheetLoadingFlags = resetSheetLoadingFlags;
})();
