const SKOKK_MAP_BACKGROUND_SRC = 'assets/skokk-hyborian-map-bg.png';
const SKOKK_MAP_TONE_CLOUD_COUNT = 5;
const SKOKK_MAP_TONE_CLOUD_ALPHA = 0.82;
const SKOKK_MAP_TONE_CLOUD_SPEED_MULTIPLIER = 2.36;
const SKOKK_MAP_TONE_CLOUD_FIELD_WIDTH_MULTIPLIER = 2.35;
const SKOKK_MAP_TONE_CLOUD_FIELD_MAX_PX = 4096;
const STYGIAN_NIGHT_BACKGROUND_SRC = 'assets/stygian-night-screensaver.png';
const HYBORIAN_CAMP_BACKGROUND_SRC = 'assets/hyborian-campfire-coals-screensaver.png';
const HYBORIAN_FIRE_VFX_ATLAS_SRC = 'assets/hyborian-fire-vfx-atlas.png';
const HYBORIAN_FLAME_SPRITES = [0, 1, 2, 3, 4, 6, 8, 10, 11, 13, 15];
const HYBORIAN_EMBER_SPRITES = [5, 7, 12, 14];
const HYBORIAN_FIRE_BASE_X = 0.475;
const HYBORIAN_FIRE_BASE_Y = 0.812;
let stygianNightBackgroundImage = null;
let skokkMapBackgroundImage = null;
let hyborianCampBackgroundImage = null;
let hyborianFireVfxAtlasImage = null;

let screensaverActive = false;
let screensaverAnimationId = null;
let idleTimer = null;
let lastActivityTime = Date.now();
let previewAnimationId = null;

// Screensaver animation state
let screensaverState = {};

/**
 * Initialize screensaver settings panel and functionality
 */
function initScreensaverSettings() {
    const panel = document.getElementById('screensaverSettingsPanel');
    if (!panel) return;

    // Close button handler
    const closeBtn = document.getElementById('closeScreensaverSettings');
    if (closeBtn) {
        closeBtn.addEventListener('click', () => {
            closePanel(panel);
            removeTaskbarEntry('screensaverSettingsPanel');
            stopPreviewAnimation();
        });
    }

    // Load saved settings
    loadScreensaverSettings();

    // Screensaver type change handler
    const typeSelect = document.getElementById('screensaverType');
    if (typeSelect) {
        typeSelect.addEventListener('change', () => {
            stopPreviewAnimation();
            updateScreensaverOptionsVisibility();
            updatePreviewText();
        });
    }

    // Setup slider value displays
    const sliders = [
        'starfieldSpeed', 'starfieldDensity',
        'mystifyLines', 'mystifySpeed',
        'flyingLogosCount', 'flyingLogosSpeed',
        'matrixSpeed', 'tentaclesCount', 'tentaclesSpeed',
        'hyborianCampSpeed', 'hyborianCampEmbers', 'hyborianCampDetail',
        'skokkMapSpeed',
        'stygianNightSpeed', 'stygianNightDust', 'stygianNightClouds',
        'deathStarSpeed', 'deathStarDensity'
    ];
    sliders.forEach(id => {
        const slider = document.getElementById(id);
        if (slider) {
            slider.addEventListener('input', () => {
                const valueSpan = document.getElementById(id + 'Value');
                if (valueSpan) valueSpan.textContent = slider.value;
            });
        }
    });

    // Matrix color picker
    const matrixColor = document.getElementById('matrixColor');
    if (matrixColor) {
        matrixColor.addEventListener('input', () => {
            const valueSpan = document.getElementById('matrixColorValue');
            if (valueSpan) valueSpan.textContent = matrixColor.value.toUpperCase();
        });
    }


    // Preview button
    const previewBtn = document.getElementById('previewScreensaver');
    if (previewBtn) {
        previewBtn.addEventListener('click', startPreviewAnimation);
    }

    // Apply button
    const applyBtn = document.getElementById('applyScreensaverSettings');
    if (applyBtn) {
        applyBtn.addEventListener('click', () => {
            saveScreensaverSettings();
            resetIdleTimer();
        });
    }

    // Reset button
    const resetBtn = document.getElementById('resetScreensaverSettings');
    if (resetBtn) {
        resetBtn.addEventListener('click', resetScreensaverSettings);
    }

    // Open screensaver settings menu button
    const openBtn = document.getElementById('openScreensaverSettings');
    if (openBtn) {
        openBtn.addEventListener('click', toggleScreensaverSettingsPanel);
    }

    // Initialize options visibility
    updateScreensaverOptionsVisibility();
    updatePreviewText();

    // Setup idle detection
    setupIdleDetection();
}

/**
 * Toggle the screensaver settings panel
 */
function toggleScreensaverSettingsPanel() {
    const panel = document.getElementById('screensaverSettingsPanel');
    if (!panel) return;

    if (panel.classList.contains('open')) {
        panel.classList.remove('open');
        panel.style.setProperty('display', 'none', 'important');
        removeTaskbarEntry('screensaverSettingsPanel');
        stopPreviewAnimation();
    } else {
        loadScreensaverSettings();
        panel.classList.add('open');
        panel.style.removeProperty('display');
        panel.style.display = '';
        bringToFront(panel);
        updateTaskbarEntry('screensaverSettingsPanel', false);
    }
}

/**
 * Update visibility of screensaver type-specific options
 */
function updateScreensaverOptionsVisibility() {
    const type = document.getElementById('screensaverType')?.value || 'none';

    const optionsSections = {
        'starfield': 'starfieldOptions',
        'mystify': 'mystifyOptions',
        'flyingLogos': 'flyingLogosOptions',
        'matrix': 'matrixOptions',
        'tentacles': 'tentaclesOptions',
        'deepOnes': 'deepOnesOptions',
        'hyborianCamp': 'hyborianCampOptions',
        'skokkMap': 'skokkMapOptions',
        'stygianNight': 'stygianNightOptions',
        'deathStar': 'deathStarOptions'
    };

    Object.entries(optionsSections).forEach(([key, sectionId]) => {
        const section = document.getElementById(sectionId);
        if (section) {
            section.style.display = (type === key) ? 'block' : 'none';
        }
    });
}

/**
 * Update preview text based on selected type
 */
function updatePreviewText() {
    const type = document.getElementById('screensaverType')?.value || 'none';
    const previewText = document.getElementById('screensaverPreviewText');
    if (previewText) {
        previewText.textContent = type === 'none' ? 'Select a screen saver' : 'Click Preview to test';
        previewText.style.display = 'block';
    }
}

/**
 * Get current settings from UI
 */
function getScreensaverNumberInput(id, fallback) {
    const parsed = parseInt(document.getElementById(id)?.value, 10);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function getScreensaverSettingsFromUI() {
    return {
        type: document.getElementById('screensaverType')?.value || 'none',
        wait: parseInt(document.getElementById('screensaverWait')?.value) || 300,
        starfield: {
            speed: parseInt(document.getElementById('starfieldSpeed')?.value) || 5,
            density: parseInt(document.getElementById('starfieldDensity')?.value) || 200
        },
        ambientSpace: {
            speed: 5
        },
        mystify: {
            lines: parseInt(document.getElementById('mystifyLines')?.value) || 2,
            speed: parseInt(document.getElementById('mystifySpeed')?.value) || 3
        },
        flyingLogos: {
            count: parseInt(document.getElementById('flyingLogosCount')?.value) || 5,
            speed: parseInt(document.getElementById('flyingLogosSpeed')?.value) || 3
        },
        matrix: {
            speed: parseInt(document.getElementById('matrixSpeed')?.value) || 5,
            color: document.getElementById('matrixColor')?.value || '#00ff00'
        },
        tentacles: {
            count: parseInt(document.getElementById('tentaclesCount')?.value) || 6,
            speed: parseInt(document.getElementById('tentaclesSpeed')?.value) || 3
        },
        deepOnes: {
            count: parseInt(document.getElementById('deepOnesCount')?.value) || 8,
            speed: parseInt(document.getElementById('deepOnesSpeed')?.value) || 3,
            bubbles: parseInt(document.getElementById('deepOnesBubbles')?.value) || 50
        },
        hyborianCamp: {
            speed: parseInt(document.getElementById('hyborianCampSpeed')?.value) || 4,
            embers: parseInt(document.getElementById('hyborianCampEmbers')?.value) || 80,
            detail: parseInt(document.getElementById('hyborianCampDetail')?.value) || 6
        },
        stygianNight: {
            speed: getScreensaverNumberInput('stygianNightSpeed', 3),
            dust: getScreensaverNumberInput('stygianNightDust', 55),
            clouds: getScreensaverNumberInput('stygianNightClouds', 5)
        },
        skokkMap: {
            speed: getScreensaverNumberInput('skokkMapSpeed', 4)
        },
        deathStar: {
            speed: parseInt(document.getElementById('deathStarSpeed')?.value) || 3,
            density: parseInt(document.getElementById('deathStarDensity')?.value) || 150
        }
    };
}

function normalizeScreensaverSettings(rawSettings) {
    const settings = { ...DEFAULT_SCREENSAVER_SETTINGS, ...(rawSettings || {}) };
    if (settings.type === 'hyborianCamp' || settings.type === 'stygianNight') {
        settings.type = 'skokkMap';
    }

    settings.hyborianCamp = {
        ...DEFAULT_SCREENSAVER_SETTINGS.hyborianCamp,
        ...(settings.hyborianCamp || {})
    };
    settings.stygianNight = {
        ...DEFAULT_SCREENSAVER_SETTINGS.stygianNight,
        ...(settings.stygianNight || {})
    };
    settings.skokkMap = {
        ...DEFAULT_SCREENSAVER_SETTINGS.skokkMap,
        ...(settings.skokkMap || {})
    };
    return settings;
}

/**
 * Save screensaver settings
 */
function saveScreensaverSettings() {
    const settings = getScreensaverSettingsFromUI();
    appStorage.setItem(getScreensaverPreferenceKey(), JSON.stringify(settings));
}

/**
 * Load screensaver settings
 */
function loadScreensaverSettings() {
    const settings = normalizeScreensaverSettings(getEffectiveScreensaverSettings());

    // Update UI
    const typeSelect = document.getElementById('screensaverType');
    if (typeSelect) typeSelect.value = settings.type;

    const waitSelect = document.getElementById('screensaverWait');
    if (waitSelect) waitSelect.value = settings.wait;

    // Starfield
    updateSlider('starfieldSpeed', settings.starfield?.speed || 5);
    updateSlider('starfieldDensity', settings.starfield?.density || 200);

    // Mystify
    updateSlider('mystifyLines', settings.mystify?.lines || 2);
    updateSlider('mystifySpeed', settings.mystify?.speed || 3);

    // Flying Logos
    updateSlider('flyingLogosCount', settings.flyingLogos?.count || 5);
    updateSlider('flyingLogosSpeed', settings.flyingLogos?.speed || 3);

    // Matrix
    updateSlider('matrixSpeed', settings.matrix?.speed || 5);
    const matrixColor = document.getElementById('matrixColor');
    if (matrixColor) {
        matrixColor.value = settings.matrix?.color || '#00ff00';
        const valueSpan = document.getElementById('matrixColorValue');
        if (valueSpan) valueSpan.textContent = matrixColor.value.toUpperCase();
    }

    // Tentacles
    updateSlider('tentaclesCount', settings.tentacles?.count || 6);
    updateSlider('tentaclesSpeed', settings.tentacles?.speed || 3);

    // Deep Ones
    updateSlider('deepOnesCount', settings.deepOnes?.count || 8);
    updateSlider('deepOnesSpeed', settings.deepOnes?.speed || 3);
    updateSlider('deepOnesBubbles', settings.deepOnes?.bubbles || 50);

    // Hyborian Campfire
    updateSlider('hyborianCampSpeed', settings.hyborianCamp?.speed || 4);
    updateSlider('hyborianCampEmbers', settings.hyborianCamp?.embers || 80);
    updateSlider('hyborianCampDetail', settings.hyborianCamp?.detail || 6);

    // Skokk Map
    updateSlider('skokkMapSpeed', settings.skokkMap?.speed ?? 4);

    // Stygian Night
    updateSlider('stygianNightSpeed', settings.stygianNight?.speed ?? 3);
    updateSlider('stygianNightDust', settings.stygianNight?.dust ?? 55);
    updateSlider('stygianNightClouds', settings.stygianNight?.clouds ?? 5);

    // Death Star
    updateSlider('deathStarSpeed', settings.deathStar?.speed || 3);
    updateSlider('deathStarDensity', settings.deathStar?.density || 150);

    updateScreensaverOptionsVisibility();
    updatePreviewText();
}

function updateSlider(id, value) {
    const slider = document.getElementById(id);
    if (slider) {
        slider.value = value;
        const valueSpan = document.getElementById(id + 'Value');
        if (valueSpan) valueSpan.textContent = value;
    }
}

/**
 * Reset screensaver settings
 */
function resetScreensaverSettings() {
    appStorage.removeItem(getScreensaverPreferenceKey());
    loadScreensaverSettings();
    stopPreviewAnimation();
    resetIdleTimer();
}

// === SCREENSAVER ANIMATIONS ===

/**
 * Start preview animation in the settings panel
 */
function startPreviewAnimation() {
    const canvas = document.getElementById('screensaverPreviewCanvas');
    if (!canvas) return;

    const previewText = document.getElementById('screensaverPreviewText');
    if (previewText) previewText.style.display = 'none';

    const settings = getScreensaverSettingsFromUI();
    if (settings.type === 'none') {
        if (previewText) {
            previewText.style.display = 'block';
            previewText.textContent = 'Select a screen saver first';
        }
        return;
    }

    stopPreviewAnimation();
    runScreensaver(canvas, settings, true);
}

/**
 * Stop preview animation
 */
function stopPreviewAnimation() {
    if (previewAnimationId) {
        cancelAnimationFrame(previewAnimationId);
        previewAnimationId = null;
    }
}

/**
 * Start the fullscreen screensaver
 */
function startScreensaver() {
    if (screensaverActive) return;

    const settings = normalizeScreensaverSettings(getEffectiveScreensaverSettings());

    if (settings.type === 'none') return;

    const overlay = document.getElementById('screensaverOverlay');
    const canvas = document.getElementById('screensaverCanvas');
    if (!overlay || !canvas) return;

    stopPreviewAnimation();
    screensaverActive = true;
    overlay.classList.add('active');

    // Set canvas size
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    runScreensaver(canvas, settings, false);
}

/**
 * Stop the fullscreen screensaver
 */
function stopScreensaver() {
    if (!screensaverActive) return;

    if (screensaverState && screensaverState.type === 'ambientSpace') {
        if (screensaverState.exiting) return;
        if (Array.isArray(screensaverState.objects) && screensaverState.objects.length) {
            screensaverState.exiting = true;
            screensaverState.exitStartedAt = performance.now();
            screensaverState.explosions = screensaverState.objects
                .slice()
                .sort((a, b) => (a.depth || 0) - (b.depth || 0))
                .map((obj, index) => ({
                    object: obj,
                    x: Number.isFinite(obj.lastScreenX) ? obj.lastScreenX : obj.x,
                    y: Number.isFinite(obj.lastScreenY) ? obj.lastScreenY : obj.y,
                    radius: Math.max(18, obj.lastRenderRadius || obj.scalePx || obj.radius || 24),
                    delay: index * 0.06,
                    duration: 0.82 + Math.random() * 0.28,
                    swirl: Math.random() * Math.PI * 2,
                    flash: 0.16 + Math.random() * 0.10
                }));
            screensaverState.exitDuration = screensaverState.explosions.reduce((max, explosion) => {
                return Math.max(max, explosion.delay + explosion.duration);
            }, 0) + 0.18;
            return;
        }
    }

    finalizeStopScreensaver();
}

function finalizeStopScreensaver() {
    if (!screensaverActive) return;
    screensaverActive = false;

    if (screensaverAnimationId) {
        cancelAnimationFrame(screensaverAnimationId);
        screensaverAnimationId = null;
    }

    const overlay = document.getElementById('screensaverOverlay');
    if (overlay) {
        overlay.classList.remove('active');
    }

    screensaverState = {};
    resetIdleTimer();
}

/**
 * Run the screensaver animation
 */
function runScreensaver(canvas, settings, isPreview) {
    const ctx = canvas.getContext('2d');

    // Set canvas size
    const rect = canvas.getBoundingClientRect();
    const requestedDpr = window.devicePixelRatio || 1;
    const displayDpr = window.VellumPiWindowPolicy && typeof window.VellumPiWindowPolicy.clampDevicePixelRatio === 'function'
        ? window.VellumPiWindowPolicy.clampDevicePixelRatio(requestedDpr)
        : requestedDpr;
    canvas.width = rect.width * displayDpr;
    canvas.height = rect.height * displayDpr;
    ctx.scale(displayDpr, displayDpr);

    const width = rect.width;
    const height = rect.height;
    let lastFrameTime = performance.now();

    // Initialize state based on type
    initScreensaverState(settings, width, height);

    function animate(now) {
        const frameNow = typeof now === 'number' ? now : performance.now();
        const dt = Math.min(0.05, Math.max(0.001, (frameNow - lastFrameTime) / 1000));
        lastFrameTime = frameNow;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, width, height);

        switch (settings.type) {
            case 'starfield':
                drawStarfield(ctx, settings.starfield, width, height);
                break;
            case 'ambientSpace':
                drawAmbientSpace(ctx, settings.ambientSpace || {}, width, height, dt);
                break;
            case 'mystify':
                drawMystify(ctx, settings.mystify, width, height);
                break;
            case 'flyingLogos':
                drawFlyingLogos(ctx, settings.flyingLogos, width, height);
                break;
            case 'matrix':
                drawMatrix(ctx, settings.matrix, width, height);
                break;
            case 'tentacles':
                drawTentacles(ctx, settings.tentacles, width, height);
                break;
            case 'deepOnes':
                drawDeepOnes(ctx, settings.deepOnes, width, height);
                break;
            case 'hyborianCamp':
                drawHyborianCamp(ctx, settings.hyborianCamp || DEFAULT_SCREENSAVER_SETTINGS.hyborianCamp, width, height, dt);
                break;
            case 'skokkMap':
                drawSkokkMapScreensaver(ctx, settings.skokkMap || DEFAULT_SCREENSAVER_SETTINGS.skokkMap, width, height, dt);
                break;
            case 'stygianNight':
                drawStygianNight(ctx, settings.stygianNight || DEFAULT_SCREENSAVER_SETTINGS.stygianNight, width, height, dt);
                break;
            case 'deathStar':
                drawDeathStar(ctx, settings.deathStar, width, height);
                break;
        }

        if (!isPreview && screensaverState && screensaverState.exiting && screensaverState.exitComplete) {
            finalizeStopScreensaver();
            return;
        }

        if (isPreview) {
            previewAnimationId = requestAnimationFrame(animate);
        } else {
            screensaverAnimationId = requestAnimationFrame(animate);
        }
    }

    animate();
}

/**
 * Initialize screensaver state
 */
function initScreensaverState(settings, width, height) {
    screensaverState = {
        type: settings.type,
        exiting: false,
        exitStartedAt: 0,
        exitDuration: 0,
        exitComplete: false,
        explosions: []
    };

    switch (settings.type) {
        case 'starfield':
            screensaverState.stars = [];
            for (let i = 0; i < settings.starfield.density; i++) {
                screensaverState.stars.push({
                    x: Math.random() * width - width / 2,
                    y: Math.random() * height - height / 2,
                    z: Math.random() * width
                });
            }
            break;

        case 'ambientSpace':
            initAmbientSpaceState(settings.ambientSpace || {}, width, height);
            break;

        case 'mystify':
            screensaverState.polygons = [];
            for (let i = 0; i < settings.mystify.lines; i++) {
                const points = [];
                for (let j = 0; j < 4; j++) {
                    points.push({
                        x: Math.random() * width,
                        y: Math.random() * height,
                        vx: (Math.random() - 0.5) * settings.mystify.speed * 2,
                        vy: (Math.random() - 0.5) * settings.mystify.speed * 2
                    });
                }
                screensaverState.polygons.push({
                    points,
                    hue: Math.random() * 360,
                    trail: []
                });
            }
            break;

        case 'flyingLogos':
            screensaverState.logos = [];
            for (let i = 0; i < settings.flyingLogos.count; i++) {
                screensaverState.logos.push({
                    x: Math.random() * width,
                    y: Math.random() * height,
                    vx: (Math.random() - 0.5) * settings.flyingLogos.speed * 3,
                    vy: (Math.random() - 0.5) * settings.flyingLogos.speed * 3,
                    size: 30 + Math.random() * 40,
                    rotation: Math.random() * Math.PI * 2,
                    rotationSpeed: (Math.random() - 0.5) * 0.05
                });
            }
            break;

        case 'matrix':
            screensaverState.columns = [];
            const fontSize = 14;
            const cols = Math.ceil(width / fontSize);
            for (let i = 0; i < cols; i++) {
                screensaverState.columns.push({
                    y: Math.random() * height,
                    speed: 0.5 + Math.random() * 0.5
                });
            }
            screensaverState.fontSize = fontSize;
            // Eldritch characters
            screensaverState.chars = 'IA! IA! CTHULHU FHTAGN PH\'NGLUI MGLW\'NAFH R\'LYEH WGAH\'NAGL NYARLATHOTEP AZATHOTH YOG-SOTHOTH SHUB-NIGGURATH HASTUR'.split('');
            break;

        case 'tentacles':
            screensaverState.tentacles = [];
            const cx = width / 2;
            const cy = height / 2;
            for (let i = 0; i < settings.tentacles.count; i++) {
                screensaverState.tentacles.push({
                    angle: (i / settings.tentacles.count) * Math.PI * 2,
                    phase: Math.random() * Math.PI * 2,
                    length: 100 + Math.random() * 150
                });
            }
            screensaverState.center = { x: cx, y: cy };
            screensaverState.time = 0;
            break;

        case 'deepOnes':
            screensaverState.creatures = [];
            for (let i = 0; i < settings.deepOnes.count; i++) {
                // Decide direction: swim left or right
                const goingRight = Math.random() > 0.5;
                // Start from off-screen on appropriate side, staggered across screen
                const startX = goingRight ? -100 - Math.random() * width : width + 100 + Math.random() * width;
                screensaverState.creatures.push({
                    x: startX,
                    y: 50 + Math.random() * (height - 100),
                    // Consistent horizontal speed in chosen direction
                    vx: (goingRight ? 1 : -1) * (0.3 + Math.random() * 0.4),
                    // Gentle vertical drift
                    vy: (Math.random() - 0.5) * 0.15,
                    size: 25 + Math.random() * 25,
                    phase: Math.random() * Math.PI * 2,
                    phaseSpeed: 0.02 + Math.random() * 0.01,
                    flipX: goingRight ? 1 : -1,
                    // Depth layer for parallax effect (0=back, 1=front)
                    depth: Math.random()
                });
            }
            screensaverState.bubbles = [];
            for (let i = 0; i < settings.deepOnes.bubbles; i++) {
                screensaverState.bubbles.push({
                    x: Math.random() * width,
                    y: Math.random() * height,  // Start scattered
                    size: 2 + Math.random() * 5,
                    speed: 0.3 + Math.random() * 0.7,
                    wobble: Math.random() * Math.PI * 2
                });
            }
            // Bottom tentacles
            screensaverState.bottomTentacles = [];
            const tentacleCount = 5 + Math.floor(Math.random() * 4);
            for (let i = 0; i < tentacleCount; i++) {
                screensaverState.bottomTentacles.push({
                    x: (i + 0.5) * (width / tentacleCount) + (Math.random() - 0.5) * 50,
                    length: 80 + Math.random() * 120,
                    phase: Math.random() * Math.PI * 2,
                    thickness: 8 + Math.random() * 8
                });
            }
            // Submarine
            screensaverState.submarine = {
                x: -200,
                y: height * 0.3 + Math.random() * height * 0.3,
                speed: 0.15 + Math.random() * 0.1,
                bobPhase: Math.random() * Math.PI * 2
            };
            screensaverState.time = 0;
            screensaverState.width = width;
            screensaverState.height = height;
            break;

        case 'hyborianCamp':
            initHyborianCampState(settings.hyborianCamp || DEFAULT_SCREENSAVER_SETTINGS.hyborianCamp, width, height);
            break;

        case 'skokkMap':
            initSkokkMapScreensaverState(settings.skokkMap || DEFAULT_SCREENSAVER_SETTINGS.skokkMap, width, height);
            break;

        case 'stygianNight':
            initStygianNightState(settings.stygianNight || DEFAULT_SCREENSAVER_SETTINGS.stygianNight, width, height);
            break;

        case 'deathStar': {
            screensaverState.rotY = 0;
            screensaverState.rotX = 0;
            screensaverState.time = 0;
            screensaverState.ds = {
                x: width * 0.5,
                y: height * 0.5,
                vx: 0.15,
                vy: 0.08
            };
            break;
        }

    }
}

// Starfield animation
function drawStarfield(ctx, settings, width, height) {
    const cx = width / 2;
    const cy = height / 2;
    const speed = settings.speed * 2;

    screensaverState.stars.forEach(star => {
        star.z -= speed;
        if (star.z <= 0) {
            star.x = Math.random() * width - cx;
            star.y = Math.random() * height - cy;
            star.z = width;
        }

        const sx = (star.x / star.z) * width + cx;
        const sy = (star.y / star.z) * height + cy;
        const size = (1 - star.z / width) * 3;
        const brightness = 1 - star.z / width;

        ctx.fillStyle = `rgba(255, 255, 255, ${brightness})`;
        ctx.beginPath();
        ctx.arc(sx, sy, size, 0, Math.PI * 2);
        ctx.fill();
    });
}

// Mystify animation
function drawMystify(ctx, settings, width, height) {
    screensaverState.polygons.forEach(polygon => {
        // Update points
        polygon.points.forEach(p => {
            p.x += p.vx;
            p.y += p.vy;
            if (p.x < 0 || p.x > width) p.vx *= -1;
            if (p.y < 0 || p.y > height) p.vy *= -1;
            p.x = Math.max(0, Math.min(width, p.x));
            p.y = Math.max(0, Math.min(height, p.y));
        });

        // Store trail
        polygon.trail.push(polygon.points.map(p => ({ x: p.x, y: p.y })));
        if (polygon.trail.length > 20) polygon.trail.shift();

        // Draw trails
        polygon.trail.forEach((trail, i) => {
            const alpha = i / polygon.trail.length;
            ctx.strokeStyle = `hsla(${polygon.hue}, 100%, 50%, ${alpha * 0.5})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(trail[0].x, trail[0].y);
            trail.forEach(p => ctx.lineTo(p.x, p.y));
            ctx.closePath();
            ctx.stroke();
        });

        // Update hue
        polygon.hue = (polygon.hue + 0.5) % 360;
    });
}

// Flying Logos animation
function drawFlyingLogos(ctx, settings, width, height) {
    screensaverState.logos.forEach(logo => {
        logo.x += logo.vx;
        logo.y += logo.vy;
        logo.rotation += logo.rotationSpeed;

        if (logo.x < 0 || logo.x > width) logo.vx *= -1;
        if (logo.y < 0 || logo.y > height) logo.vy *= -1;

        ctx.save();
        ctx.translate(logo.x, logo.y);
        ctx.rotate(logo.rotation);

        // Draw Cthulhu-like shape
        ctx.fillStyle = '#1a5f1a';
        ctx.strokeStyle = '#0a3f0a';
        ctx.lineWidth = 2;

        // Head
        ctx.beginPath();
        ctx.arc(0, 0, logo.size * 0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Tentacles
        for (let i = 0; i < 6; i++) {
            const angle = (i / 6) * Math.PI + Math.PI / 2;
            ctx.beginPath();
            ctx.moveTo(0, logo.size * 0.3);
            const cx1 = Math.sin(angle) * logo.size * 0.3;
            const cy1 = logo.size * 0.5;
            const cx2 = Math.sin(angle) * logo.size * 0.4;
            const cy2 = logo.size * 0.8;
            const ex = Math.sin(angle) * logo.size * 0.2;
            const ey = logo.size;
            ctx.bezierCurveTo(cx1, cy1, cx2, cy2, ex, ey);
            ctx.lineWidth = 3;
            ctx.stroke();
        }

        // Eyes
        ctx.fillStyle = '#ff0000';
        ctx.beginPath();
        ctx.arc(-logo.size * 0.15, -logo.size * 0.1, logo.size * 0.08, 0, Math.PI * 2);
        ctx.arc(logo.size * 0.15, -logo.size * 0.1, logo.size * 0.08, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
    });
}

// Matrix/Eldritch Text animation
function drawMatrix(ctx, settings, width, height) {
    const fontSize = screensaverState.fontSize;
    const speed = settings.speed;

    ctx.font = `${fontSize}px monospace`;
    ctx.fillStyle = settings.color;

    screensaverState.columns.forEach((col, i) => {
        const char = screensaverState.chars[Math.floor(Math.random() * screensaverState.chars.length)];
        const x = i * fontSize;

        ctx.fillStyle = settings.color;
        ctx.fillText(char, x, col.y);

        col.y += fontSize * col.speed * (speed / 5);
        if (col.y > height && Math.random() > 0.98) {
            col.y = 0;
        }
    });

    // Fade effect
    ctx.fillStyle = 'rgba(0, 0, 0, 0.05)';
    ctx.fillRect(0, 0, width, height);
}

// Tentacles animation
function drawTentacles(ctx, settings, width, height) {
    const cx = screensaverState.center.x;
    const cy = screensaverState.center.y;
    screensaverState.time += 0.02 * settings.speed;

    // Dark center
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, 100);
    gradient.addColorStop(0, '#1a0a2e');
    gradient.addColorStop(1, '#000');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(cx, cy, 100, 0, Math.PI * 2);
    ctx.fill();

    screensaverState.tentacles.forEach((tent, i) => {
        const baseAngle = tent.angle + Math.sin(screensaverState.time + tent.phase) * 0.3;

        ctx.strokeStyle = `hsl(${280 + i * 10}, 70%, 30%)`;
        ctx.lineWidth = 8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx, cy);

        let x = cx;
        let y = cy;
        const segments = 20;

        for (let j = 0; j < segments; j++) {
            const segmentLength = tent.length / segments;
            const waveOffset = Math.sin(screensaverState.time * 2 + j * 0.5 + tent.phase) * 20;
            const angle = baseAngle + waveOffset * 0.02;

            x += Math.cos(angle) * segmentLength;
            y += Math.sin(angle) * segmentLength;
            ctx.lineTo(x, y);

            ctx.lineWidth = 8 - (j / segments) * 6;
        }
        ctx.stroke();
    });

    // Central eye
    ctx.fillStyle = '#ff0000';
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(cx + Math.sin(screensaverState.time) * 5, cy, 8, 0, Math.PI * 2);
    ctx.fill();
}

// Deep Ones animation - fish-like humanoids swimming in murky depths
function drawDeepOnes(ctx, settings, width, height) {
    screensaverState.time += 0.01 * settings.speed;

    // Dark underwater gradient background
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, '#0a1520');
    gradient.addColorStop(0.5, '#0d2030');
    gradient.addColorStop(1, '#051015');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);

    // Draw subtle light rays from above
    ctx.save();
    for (let i = 0; i < 5; i++) {
        const rayX = width * (0.1 + i * 0.2);
        const rayGradient = ctx.createLinearGradient(rayX, 0, rayX + 100, height);
        rayGradient.addColorStop(0, 'rgba(100, 150, 180, 0.08)');
        rayGradient.addColorStop(1, 'rgba(100, 150, 180, 0)');
        ctx.fillStyle = rayGradient;
        ctx.beginPath();
        ctx.moveTo(rayX - 20, 0);
        ctx.lineTo(rayX + 80, height);
        ctx.lineTo(rayX + 120, height);
        ctx.lineTo(rayX + 20, 0);
        ctx.fill();
    }
    ctx.restore();

    // Draw bubbles
    screensaverState.bubbles.forEach(bubble => {
        bubble.y -= bubble.speed * settings.speed * 0.5;
        bubble.wobble += 0.02;
        bubble.x += Math.sin(bubble.wobble) * 0.3;

        if (bubble.y < -10) {
            bubble.y = height + 10;
            bubble.x = Math.random() * width;
        }

        ctx.fillStyle = 'rgba(150, 200, 220, 0.3)';
        ctx.beginPath();
        ctx.arc(bubble.x, bubble.y, bubble.size, 0, Math.PI * 2);
        ctx.fill();

        // Bubble highlight
        ctx.fillStyle = 'rgba(200, 230, 255, 0.2)';
        ctx.beginPath();
        ctx.arc(bubble.x - bubble.size * 0.3, bubble.y - bubble.size * 0.3, bubble.size * 0.3, 0, Math.PI * 2);
        ctx.fill();
    });

    // Draw murky bottom area
    const bottomGrad = ctx.createLinearGradient(0, height - 80, 0, height);
    bottomGrad.addColorStop(0, 'rgba(10, 20, 25, 0)');
    bottomGrad.addColorStop(0.5, 'rgba(15, 25, 30, 0.6)');
    bottomGrad.addColorStop(1, 'rgba(10, 15, 20, 0.9)');
    ctx.fillStyle = bottomGrad;
    ctx.fillRect(0, height - 80, width, 80);

    // Draw bottom tentacles
    if (screensaverState.bottomTentacles) {
        screensaverState.bottomTentacles.forEach((tent, i) => {
            tent.phase += 0.015 * settings.speed;

            // Calculate tentacle path points
            const points = [];
            const segments = 20;
            let x = tent.x;
            let y = height + 20;

            points.push({ x, y });

            for (let j = 1; j <= segments; j++) {
                const t = j / segments;
                const segLen = tent.length / segments;

                // Organic wave motion - slower at base, more at tip
                const waveAmp = 8 + t * 25;
                const waveFreq = 0.3 + t * 0.2;
                const wave = Math.sin(tent.phase + j * waveFreq) * waveAmp * t;

                // Slight curl tendency
                const curl = Math.sin(tent.phase * 0.5 + i) * t * t * 30;

                x = tent.x + wave + curl;
                y -= segLen;

                points.push({ x, y });
            }

            // Draw tentacle body with gradient
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';

            // Draw multiple passes for thickness effect
            for (let pass = 0; pass < 3; pass++) {
                ctx.beginPath();
                ctx.moveTo(points[0].x, points[0].y);

                // Use quadratic curves for smooth path
                for (let j = 1; j < points.length - 1; j++) {
                    const xc = (points[j].x + points[j + 1].x) / 2;
                    const yc = (points[j].y + points[j + 1].y) / 2;
                    ctx.quadraticCurveTo(points[j].x, points[j].y, xc, yc);
                }
                ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);

                if (pass === 0) {
                    // Outer dark edge
                    ctx.strokeStyle = '#0a1518';
                    ctx.lineWidth = tent.thickness + 4;
                } else if (pass === 1) {
                    // Main body color
                    ctx.strokeStyle = '#1a3535';
                    ctx.lineWidth = tent.thickness;
                } else {
                    // Inner highlight
                    ctx.strokeStyle = '#254545';
                    ctx.lineWidth = tent.thickness * 0.4;
                }
                ctx.stroke();
            }

            // Draw suction cups on inside of tentacle
            ctx.fillStyle = '#2a4a4a';
            for (let j = 2; j < points.length - 2; j += 2) {
                const p = points[j];
                const pNext = points[j + 1] || points[j];

                // Direction perpendicular to tentacle
                const dx = pNext.x - points[j - 1].x;
                const dy = pNext.y - points[j - 1].y;
                const len = Math.sqrt(dx * dx + dy * dy) || 1;
                const perpX = -dy / len;
                const perpY = dx / len;

                // Suction cup size decreases toward tip
                const t = j / points.length;
                const cupSize = (tent.thickness * 0.35) * (1 - t * 0.6);

                // Offset to inner side of tentacle
                const offsetDist = tent.thickness * 0.3;
                const cupX = p.x + perpX * offsetDist;
                const cupY = p.y + perpY * offsetDist;

                // Draw suction cup (oval shape)
                ctx.beginPath();
                ctx.ellipse(cupX, cupY, cupSize, cupSize * 0.6, Math.atan2(dy, dx), 0, Math.PI * 2);
                ctx.fill();

                // Inner darker circle
                ctx.fillStyle = '#1a3030';
                ctx.beginPath();
                ctx.arc(cupX, cupY, cupSize * 0.4, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = '#2a4a4a';
            }

            // Pointed tip
            const tip = points[points.length - 1];
            const preTip = points[points.length - 3];
            ctx.fillStyle = '#1a3030';
            ctx.beginPath();
            ctx.moveTo(tip.x, tip.y);
            ctx.lineTo(tip.x - 3, tip.y + 8);
            ctx.lineTo(tip.x + 3, tip.y + 8);
            ctx.fill();
        });
    }

    // Draw submarine
    if (screensaverState.submarine) {
        const sub = screensaverState.submarine;
        sub.x += sub.speed * settings.speed;
        sub.bobPhase += 0.015 * settings.speed;

        // Respawn when off screen
        if (sub.x > width + 250) {
            sub.x = -200;
            sub.y = height * 0.2 + Math.random() * height * 0.4;
        }

        const bobY = Math.sin(sub.bobPhase) * 8;
        const tiltAngle = Math.sin(sub.bobPhase * 0.7) * 0.05;

        ctx.save();
        ctx.translate(sub.x, sub.y + bobY);
        ctx.rotate(tiltAngle);

        // Submarine glow/light cone
        const lightGrad = ctx.createRadialGradient(70, 0, 0, 70, 0, 150);
        lightGrad.addColorStop(0, 'rgba(255, 255, 200, 0.15)');
        lightGrad.addColorStop(0.5, 'rgba(255, 255, 150, 0.05)');
        lightGrad.addColorStop(1, 'rgba(255, 255, 100, 0)');
        ctx.fillStyle = lightGrad;
        ctx.beginPath();
        ctx.moveTo(70, -5);
        ctx.lineTo(220, -60);
        ctx.lineTo(220, 60);
        ctx.lineTo(70, 5);
        ctx.fill();

        // Main hull
        ctx.fillStyle = '#3a3a3a';
        ctx.beginPath();
        ctx.ellipse(0, 0, 60, 20, 0, 0, Math.PI * 2);
        ctx.fill();

        // Hull highlight
        ctx.fillStyle = '#4a4a4a';
        ctx.beginPath();
        ctx.ellipse(0, -8, 50, 8, 0, Math.PI, Math.PI * 2);
        ctx.fill();

        // Conning tower
        ctx.fillStyle = '#333';
        ctx.beginPath();
        ctx.roundRect(-15, -35, 25, 20, 5);
        ctx.fill();

        // Periscope
        ctx.strokeStyle = '#2a2a2a';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-5, -35);
        ctx.lineTo(-5, -50);
        ctx.lineTo(5, -50);
        ctx.stroke();

        // Propeller
        ctx.fillStyle = '#555';
        const propAngle = screensaverState.time * 10;
        ctx.save();
        ctx.translate(-60, 0);
        ctx.rotate(propAngle);
        for (let b = 0; b < 4; b++) {
            ctx.rotate(Math.PI / 2);
            ctx.fillRect(-2, 0, 4, 12);
        }
        ctx.restore();

        // Porthole windows
        ctx.fillStyle = 'rgba(255, 255, 200, 0.6)';
        ctx.beginPath();
        ctx.arc(25, 0, 5, 0, Math.PI * 2);
        ctx.arc(0, 0, 5, 0, Math.PI * 2);
        ctx.arc(-25, 0, 5, 0, Math.PI * 2);
        ctx.fill();

        // Front light
        ctx.fillStyle = 'rgba(255, 255, 150, 0.9)';
        ctx.beginPath();
        ctx.arc(55, 0, 4, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
    }

    // Sort creatures by depth (back to front)
    const sortedCreatures = [...screensaverState.creatures].sort((a, b) => a.depth - b.depth);

    // Draw Deep Ones (fish-like humanoids)
    sortedCreatures.forEach(creature => {
        // Speed based on depth (parallax: back=slower, front=faster)
        const depthSpeed = 0.5 + creature.depth * 0.8;

        // Update position smoothly
        creature.x += creature.vx * settings.speed * depthSpeed;
        creature.y += creature.vy * settings.speed * depthSpeed;
        creature.phase += creature.phaseSpeed * settings.speed;

        // Gentle vertical oscillation
        creature.y += Math.sin(screensaverState.time * 2 + creature.phase) * 0.1;

        // Respawn when fully off screen (don't wrap - swim through)
        const margin = creature.size * 3;
        if (creature.flipX === 1 && creature.x > width + margin) {
            // Was going right, respawn on left
            creature.x = -margin;
            creature.y = 50 + Math.random() * (height - 100);
            creature.depth = Math.random();
        } else if (creature.flipX === -1 && creature.x < -margin) {
            // Was going left, respawn on right
            creature.x = width + margin;
            creature.y = 50 + Math.random() * (height - 100);
            creature.depth = Math.random();
        }

        // Keep vertical position in bounds with soft bounce
        if (creature.y < 30) {
            creature.y = 30;
            creature.vy = Math.abs(creature.vy) * 0.5;
        }
        if (creature.y > height - 30) {
            creature.y = height - 30;
            creature.vy = -Math.abs(creature.vy) * 0.5;
        }

        // Smooth swimming motion
        const swimOffset = Math.sin(creature.phase) * 3;

        ctx.save();
        ctx.translate(creature.x, creature.y + swimOffset);
        ctx.scale(creature.flipX, 1);

        // Depth-based opacity and size (back creatures are dimmer and smaller)
        const depthOpacity = 0.4 + creature.depth * 0.6;

        // Edge fading - fade in/out near screen edges
        const edgeFadeDistance = 150;
        let edgeOpacity = 1.0;
        if (creature.x < edgeFadeDistance) {
            edgeOpacity = Math.max(0, creature.x / edgeFadeDistance);
        } else if (creature.x > width - edgeFadeDistance) {
            edgeOpacity = Math.max(0, (width - creature.x) / edgeFadeDistance);
        }

        ctx.globalAlpha = depthOpacity * edgeOpacity;
        const depthScale = 0.6 + creature.depth * 0.4;

        const s = creature.size * depthScale;

        // Body (elongated oval)
        ctx.fillStyle = '#1a4a3a';
        ctx.beginPath();
        ctx.ellipse(0, 0, s * 1.2, s * 0.7, 0, 0, Math.PI * 2);
        ctx.fill();

        // Scales pattern
        ctx.fillStyle = '#0d3025';
        for (let row = -2; row <= 2; row++) {
            for (let col = -3; col <= 2; col++) {
                const scaleX = col * s * 0.25 + (row % 2) * s * 0.125;
                const scaleY = row * s * 0.2;
                ctx.beginPath();
                ctx.arc(scaleX, scaleY, s * 0.1, 0, Math.PI, true);
                ctx.fill();
            }
        }

        // Head (more rounded)
        ctx.fillStyle = '#1a4a3a';
        ctx.beginPath();
        ctx.arc(s * 0.9, -s * 0.1, s * 0.5, 0, Math.PI * 2);
        ctx.fill();

        // Bulging fish eye
        ctx.fillStyle = '#c0d060';
        ctx.beginPath();
        ctx.arc(s * 1.1, -s * 0.25, s * 0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#000';
        ctx.beginPath();
        ctx.arc(s * 1.15, -s * 0.25, s * 0.08, 0, Math.PI * 2);
        ctx.fill();

        // Wide fish mouth
        ctx.strokeStyle = '#0a2a20';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(s * 1.3, s * 0.1);
        ctx.quadraticCurveTo(s * 1.5, s * 0.15, s * 1.4, s * 0.3);
        ctx.stroke();

        // Dorsal fin
        ctx.fillStyle = '#0d3025';
        ctx.beginPath();
        ctx.moveTo(-s * 0.3, -s * 0.6);
        ctx.quadraticCurveTo(s * 0.1, -s * 1.2, s * 0.5, -s * 0.6);
        ctx.closePath();
        ctx.fill();

        // Tail fin (with swimming motion)
        const tailWave = Math.sin(creature.phase * 2) * 0.3;
        ctx.fillStyle = '#0d3025';
        ctx.beginPath();
        ctx.moveTo(-s * 1.0, 0);
        ctx.quadraticCurveTo(-s * 1.5, -s * 0.5 + tailWave * s, -s * 1.8, -s * 0.3);
        ctx.quadraticCurveTo(-s * 1.4, 0, -s * 1.8, s * 0.3);
        ctx.quadraticCurveTo(-s * 1.5, s * 0.5 + tailWave * s, -s * 1.0, 0);
        ctx.fill();

        // Webbed hand reaching out
        ctx.fillStyle = '#1a4a3a';
        ctx.beginPath();
        ctx.moveTo(s * 0.3, s * 0.5);
        ctx.quadraticCurveTo(s * 0.8, s * 0.8 + swimOffset * 0.2, s * 0.6, s * 1.0);
        ctx.quadraticCurveTo(s * 0.4, s * 0.9, s * 0.3, s * 0.5);
        ctx.fill();

        // Webbing on hand
        ctx.strokeStyle = '#0d3025';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(s * 0.5, s * 0.7);
        ctx.lineTo(s * 0.55, s * 0.95);
        ctx.moveTo(s * 0.45, s * 0.75);
        ctx.lineTo(s * 0.48, s * 0.92);
        ctx.stroke();

        ctx.restore();
    });

    // Reset alpha for particles
    ctx.globalAlpha = 1.0;

    // Add some floating particles/debris (slow drift)
    ctx.fillStyle = 'rgba(80, 120, 100, 0.15)';
    for (let i = 0; i < 15; i++) {
        const px = (i * 137 + screensaverState.time * 3) % width;
        const py = (i * 89 + screensaverState.time * 1.5 + Math.sin(screensaverState.time + i) * 10) % height;
        ctx.beginPath();
        ctx.arc(px, py, 1 + (i % 2), 0, Math.PI * 2);
        ctx.fill();
    }
}

function getSkokkMapRange(value, fallback, min, max) {
    const parsed = parseInt(value, 10);
    const resolved = Number.isFinite(parsed) ? parsed : fallback;
    return Math.max(min, Math.min(max, resolved));
}

function getSkokkMapBackgroundImage() {
    if (skokkMapBackgroundImage) return skokkMapBackgroundImage;
    const image = new Image();
    image.decoding = 'async';
    image.loading = 'eager';
    image.src = SKOKK_MAP_BACKGROUND_SRC;
    skokkMapBackgroundImage = image;
    return image;
}

function initSkokkMapScreensaverState(settings, width, height) {
    screensaverState.time = 0;
    screensaverState.skokkMap = {
        width,
        height,
        cloudFields: buildSkokkMapToneCloudBanks(width, height)
    };

    getSkokkMapBackgroundImage();
}

function drawSkokkMapScreensaver(ctx, settings, width, height, dt) {
    const state = screensaverState.skokkMap;
    if (!state) return;

    const speed = getSkokkMapRange(settings.speed, 4, 1, 10) / 4;
    screensaverState.time += dt * speed;
    const time = screensaverState.time;

    const hasMap = drawSkokkMapBitmap(ctx, width, height, time);
    if (!hasMap) {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, width, height);
        return;
    }
    drawSkokkMapToneClouds(ctx, state, width, height, time);
}

function drawSkokkMapBitmap(ctx, width, height, time) {
    const image = getSkokkMapBackgroundImage();
    if (!image.complete || !image.naturalWidth || !image.naturalHeight) return false;

    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const sw = width / scale;
    const sh = height / scale;
    const sx = Math.max(0, Math.min(image.naturalWidth - sw, (image.naturalWidth - sw) * 0.5));
    const sy = Math.max(0, Math.min(image.naturalHeight - sh, (image.naturalHeight - sh) * 0.5));

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);
    ctx.restore();
    return true;
}

function drawSkokkMapToneClouds(ctx, state, width, height, time) {
    if (!width || !height || !state.cloudFields || !state.cloudFields.length) return;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    state.cloudFields.forEach((field) => {
        if (!field.canvas) return;
        const fieldWidth = field.width;
        const fieldHeight = field.height;
        const drift = skokkMapWrap(field.start + time * field.speed, fieldWidth);
        const wobbleY = Math.sin(time * field.wobbleRate + field.phase) * height * field.wobbleAmount;
        ctx.globalCompositeOperation = field.composite;
        ctx.globalAlpha = field.opacity;
        for (let x = -drift - fieldWidth; x < width + fieldWidth; x += fieldWidth) {
            ctx.drawImage(field.canvas, x, field.y + wobbleY, fieldWidth, fieldHeight);
        }
    });
    ctx.globalAlpha = 1;
    ctx.restore();
}

function buildSkokkMapToneCloudBanks(width, height) {
    if (!width || !height || typeof document === 'undefined') return [];
    const fieldWidth = Math.min(
        SKOKK_MAP_TONE_CLOUD_FIELD_MAX_PX,
        Math.max(width * 1.45, width * SKOKK_MAP_TONE_CLOUD_FIELD_WIDTH_MULTIPLIER)
    );
    return [
        createSkokkMapToneCloudField({
            seed: 82183,
            tone: 'highlight',
            composite: 'screen',
            width: fieldWidth,
            viewportWidth: width,
            height,
            y: 0,
            speed: SKOKK_MAP_TONE_CLOUD_SPEED_MULTIPLIER * 13.5,
            opacity: 0.94,
            alpha: SKOKK_MAP_TONE_CLOUD_ALPHA,
            start: width * 0.37,
            phase: 1.2,
            wobbleRate: 0.018,
            wobbleAmount: 0.018
        }),
        createSkokkMapToneCloudField({
            seed: 43991,
            tone: 'shadow',
            composite: 'source-over',
            width: fieldWidth,
            viewportWidth: width,
            height,
            y: 0,
            speed: SKOKK_MAP_TONE_CLOUD_SPEED_MULTIPLIER * 9.5,
            opacity: 0.62,
            alpha: SKOKK_MAP_TONE_CLOUD_ALPHA * 0.7,
            start: width * 1.12,
            phase: 3.4,
            wobbleRate: 0.014,
            wobbleAmount: 0.012
        }),
        createSkokkMapToneCloudField({
            seed: 61843,
            tone: 'highlight',
            composite: 'screen',
            width: fieldWidth,
            viewportWidth: width,
            height,
            y: 0,
            speed: SKOKK_MAP_TONE_CLOUD_SPEED_MULTIPLIER * 6.8,
            opacity: 0.55,
            alpha: SKOKK_MAP_TONE_CLOUD_ALPHA * 0.52,
            start: width * 1.74,
            phase: 5.1,
            wobbleRate: 0.011,
            wobbleAmount: 0.01
        })
    ];
}

function createSkokkMapToneCloudField(field) {
    const cloudCanvas = document.createElement('canvas');
    cloudCanvas.width = Math.ceil(field.width);
    cloudCanvas.height = Math.ceil(field.height);
    const cloudCtx = cloudCanvas.getContext('2d', { alpha: true });
    if (!cloudCtx) return { ...field, canvas: cloudCanvas };
    cloudCtx.imageSmoothingEnabled = true;
    cloudCtx.imageSmoothingQuality = 'high';
    const bankCount = Math.max(6, SKOKK_MAP_TONE_CLOUD_COUNT + 3);
    for (let i = 0; i < bankCount; i += 1) {
        const seed = field.seed + i * 9137;
        const x = skokkMapHashRandom(seed * 1.17) * field.width;
        const y = field.height * (0.08 + skokkMapHashRandom(seed * 1.41) * 0.78);
        const cloudW = field.viewportWidth ? field.viewportWidth : field.width / SKOKK_MAP_TONE_CLOUD_FIELD_WIDTH_MULTIPLIER;
        const sourceWidth = cloudW * (0.3 + skokkMapHashRandom(seed * 1.83) * 0.46);
        const sourceHeight = field.height * (0.17 + skokkMapHashRandom(seed * 2.19) * 0.22);
        const angle = -0.12 + skokkMapHashRandom(seed * 2.61) * 0.24;
        const alpha = field.alpha * (0.55 + skokkMapHashRandom(seed * 3.07) * 0.36);
        drawSkokkMapCloudBank(cloudCtx, x, y, sourceWidth, sourceHeight, angle, seed, alpha, field.tone);
        if (x < sourceWidth) drawSkokkMapCloudBank(cloudCtx, x + field.width, y, sourceWidth, sourceHeight, angle, seed + 17, alpha, field.tone);
        if (x > field.width - sourceWidth) drawSkokkMapCloudBank(cloudCtx, x - field.width, y, sourceWidth, sourceHeight, angle, seed + 31, alpha, field.tone);
    }
    return { ...field, canvas: cloudCanvas };
}

function drawSkokkMapCloudBank(ctx, x, y, cloudW, cloudH, angle, seed, alpha, tone) {
    const rx = cloudW * 0.5;
    const ry = cloudH * 0.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    const dark = tone === 'highlight' ? '232, 236, 232' : '154, 165, 164';
    const mid = tone === 'highlight' ? '246, 248, 241' : '201, 209, 205';
    const edge = tone === 'highlight' ? '255, 253, 240' : '226, 230, 220';
    drawSkokkMapSoftCloudEllipse(ctx, 0, 0, rx * 0.76, ry * 0.82, 0, mid, alpha * 0.18);
    drawSkokkMapSoftCloudEllipse(ctx, -rx * 0.08, ry * 0.03, rx * 0.54, ry * 0.72, 0.05, dark, alpha * 0.16);
    drawSkokkMapSoftCloudEllipse(ctx, rx * 0.12, -ry * 0.04, rx * 0.46, ry * 0.64, -0.08, edge, alpha * 0.1);

    const lobeCount = 24 + Math.floor(skokkMapHashRandom(seed * 7.1) * 14);
    const bankSpan = rx * 1.54;
    for (let i = 0; i < lobeCount; i += 1) {
        const localSeed = seed + i * 1193 + 311;
        const u = lobeCount <= 1 ? 0.5 : i / (lobeCount - 1);
        const row = i % 3;
        const rowOffset = row === 0 ? -0.18 : row === 1 ? 0.08 : 0.28;
        const lx = (u - 0.5) * bankSpan + (skokkMapHashRandom(localSeed) - 0.5) * ry * 1.05;
        const wave = Math.sin(u * Math.PI * 2.4 + seed * 0.003) * ry * 0.18;
        const ly = rowOffset * ry + wave + (skokkMapHashRandom(localSeed * 1.7) - 0.5) * ry * 0.56;
        const puff = ry * (0.34 + skokkMapHashRandom(localSeed * 2.2) * 0.72);
        const lrX = puff * (0.82 + skokkMapHashRandom(localSeed * 3.2) * 0.46);
        const lrY = puff * (0.68 + skokkMapHashRandom(localSeed * 3.9) * 0.38);
        const color = skokkMapHashRandom(localSeed * 4.3) > 0.58
            ? (tone === 'highlight' ? '255, 255, 248' : '196, 205, 201')
            : (tone === 'highlight' ? '238, 244, 242' : '169, 182, 180');
        const lobeAlpha = alpha * (0.22 + skokkMapHashRandom(localSeed * 5.1) * 0.28);
        drawSkokkMapSoftCloudEllipse(ctx, lx, ly, lrX, lrY, (skokkMapHashRandom(localSeed * 5.5) - 0.5) * 0.22, color, lobeAlpha);
    }
    ctx.restore();
}

function drawSkokkMapSoftCloudEllipse(ctx, x, y, rx, ry, angle, color, alpha) {
    if (alpha <= 0 || rx <= 0 || ry <= 0) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle || 0);
    ctx.scale(rx, ry);
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, 'rgba(' + color + ', ' + alpha + ')');
    gradient.addColorStop(0.48, 'rgba(' + color + ', ' + (alpha * 0.96) + ')');
    gradient.addColorStop(0.68, 'rgba(' + color + ', ' + (alpha * 0.72) + ')');
    gradient.addColorStop(0.86, 'rgba(' + color + ', ' + (alpha * 0.2) + ')');
    gradient.addColorStop(1, 'rgba(' + color + ', 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
}

function skokkMapHashRandom(seed) {
    let value = Math.floor(seed || 1) % 0x7fffffff;
    value = (value * 48271) % 0x7fffffff;
    return value / 0x7fffffff;
}

function skokkMapWrap(value, limit) {
    if (!limit) return 0;
    return ((value % limit) + limit) % limit;
}

function getStygianNightRange(value, fallback, min, max) {
    const parsed = parseInt(value, 10);
    const resolved = Number.isFinite(parsed) ? parsed : fallback;
    return Math.max(min, Math.min(max, resolved));
}

function resetStygianNightShootingStar(star, width, height, delay) {
    const base = Math.min(width, height);
    const speed = base * (0.38 + Math.random() * 0.34);
    star.wait = Number.isFinite(delay) ? delay : 4 + Math.random() * 13;
    star.age = 0;
    star.life = 0.70 + Math.random() * 0.55;
    star.startX = width * (0.10 + Math.random() * 0.70);
    star.startY = height * (0.05 + Math.random() * 0.28);
    star.vx = speed * (0.82 + Math.random() * 0.28);
    star.vy = speed * (0.24 + Math.random() * 0.18);
    star.length = base * (0.070 + Math.random() * 0.060);
    star.alpha = 0.32 + Math.random() * 0.30;
}

function initStygianNightState(settings, width, height) {
    const dustLevel = getStygianNightRange(settings.dust, 55, 0, 100);
    const cloudLevel = getStygianNightRange(settings.clouds, 5, 0, 10);
    const starCount = Math.round(Math.max(120, Math.min(360, (width * height) / 5600)));
    const dustCount = Math.round(dustLevel * 2.4);
    const cloudCount = Math.ceil(cloudLevel / 2) + 1;

    screensaverState.time = 0;
    screensaverState.stygianNight = {
        width,
        height,
        stars: [],
        dust: [],
        cloudBands: [],
        windSheets: [],
        shootingStars: [],
        moon: {
            x: width * 0.18,
            y: height * 0.21,
            radius: Math.min(width, height) * 0.070,
            phase: Math.random() * Math.PI * 2
        },
        noisePattern: null
    };

    const state = screensaverState.stygianNight;
    for (let i = 0; i < starCount; i++) {
        state.stars.push({
            x: Math.random() * width,
            y: Math.random() * height * 0.72,
            size: 0.45 + Math.random() * 1.35,
            alpha: 0.10 + Math.random() * 0.34,
            phase: Math.random() * Math.PI * 2,
            twinkle: 0.22 + Math.random() * 0.52,
            drift: (Math.random() - 0.5) * 0.030
        });
    }

    for (let i = 0; i < dustCount; i++) {
        state.dust.push({
            x: Math.random() * (width + 80) - 40,
            y: height * (0.56 + Math.random() * 0.38),
            size: 0.8 + Math.random() * 2.8,
            alpha: 0.026 + Math.random() * 0.088,
            phase: Math.random() * Math.PI * 2,
            speed: Math.min(width, height) * (0.016 + Math.random() * 0.034)
        });
    }

    for (let i = 0; i < cloudCount; i++) {
        const direction = Math.random() > 0.5 ? 1 : -1;
        state.cloudBands.push({
            x: Math.random() * width,
            y: height * (0.18 + Math.random() * 0.30),
            w: width * (0.30 + Math.random() * 0.34),
            h: height * (0.055 + Math.random() * 0.11),
            alpha: 0.050 + Math.random() * 0.085,
            phase: Math.random() * Math.PI * 2,
            speed: direction * (0.016 + Math.random() * 0.030)
        });
    }

    const windSheetCount = 3 + Math.ceil(dustLevel / 35);
    for (let i = 0; i < windSheetCount; i++) {
        state.windSheets.push({
            x: Math.random() * width,
            y: height * (0.58 + Math.random() * 0.25),
            w: width * (0.42 + Math.random() * 0.44),
            h: height * (0.030 + Math.random() * 0.055),
            alpha: 0.045 + Math.random() * 0.065,
            phase: Math.random() * Math.PI * 2,
            speed: 0.030 + Math.random() * 0.038
        });
    }

    for (let i = 0; i < 3; i++) {
        const shootingStar = {};
        resetStygianNightShootingStar(shootingStar, width, height, 1.5 + i * 4.5 + Math.random() * 3);
        state.shootingStars.push(shootingStar);
    }

    getStygianNightBackgroundImage();
}

function drawStygianNight(ctx, settings, width, height, dt) {
    const state = screensaverState.stygianNight;
    if (!state) return;

    const speed = getStygianNightRange(settings.speed, 3, 1, 10) / 3.5;
    screensaverState.time += dt * speed;
    const time = screensaverState.time;

    const hasBitmapBackground = drawStygianNightBitmapBackground(ctx, width, height, time);
    if (!hasBitmapBackground) {
        drawStygianNightFallbackSky(ctx, width, height);
    }

    drawStygianNightMoonGlow(ctx, state, width, height, time);
    drawStygianNightStars(ctx, state, width, height, time);
    drawStygianNightClouds(ctx, state, settings, width, height, time);
    drawStygianNightShootingStars(ctx, state, width, height, dt, speed);
    drawStygianNightWindSheets(ctx, state, settings, width, height, time);
    drawStygianNightDust(ctx, state, settings, width, height, time);
    drawStygianNightGrain(ctx, state, width, height);
    drawStygianNightVignette(ctx, width, height);
}

function getStygianNightBackgroundImage() {
    if (stygianNightBackgroundImage) return stygianNightBackgroundImage;
    const image = new Image();
    image.decoding = 'async';
    image.loading = 'eager';
    image.src = STYGIAN_NIGHT_BACKGROUND_SRC;
    stygianNightBackgroundImage = image;
    return image;
}

function drawStygianNightBitmapBackground(ctx, width, height, time) {
    const image = getStygianNightBackgroundImage();
    if (!image.complete || !image.naturalWidth || !image.naturalHeight) return false;

    const zoom = 1.085 + Math.sin(time * 0.055) * 0.012;
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight) * zoom;
    const drawW = image.naturalWidth * scale;
    const drawH = image.naturalHeight * scale;
    const driftX = Math.sin(time * 0.135) * width * 0.034 + Math.sin(time * 0.043) * width * 0.018;
    const driftY = Math.cos(time * 0.105) * height * 0.024;
    const dx = Math.max(width - drawW, Math.min(0, (width - drawW) * 0.5 + driftX));
    const dy = Math.max(height - drawH, Math.min(0, (height - drawH) * 0.5 + driftY));

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(image, dx, dy, drawW, drawH);
    ctx.restore();
    return true;
}

function drawStygianNightFallbackSky(ctx, width, height) {
    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, '#02050c');
    sky.addColorStop(0.46, '#071124');
    sky.addColorStop(0.70, '#121323');
    sky.addColorStop(1, '#050403');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);

    const horizon = ctx.createLinearGradient(0, height * 0.55, 0, height);
    horizon.addColorStop(0, 'rgba(53, 43, 33, 0)');
    horizon.addColorStop(0.48, 'rgba(73, 58, 40, 0.18)');
    horizon.addColorStop(1, 'rgba(5, 4, 3, 0.80)');
    ctx.fillStyle = horizon;
    ctx.fillRect(0, height * 0.48, width, height * 0.52);
}

function drawStygianNightStars(ctx, state, width, height, time) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    state.stars.forEach(star => {
        const x = (star.x + time * star.drift * width + width) % width;
        const y = star.y + Math.sin(time * 0.20 + star.phase) * 0.70;
        const alpha = star.alpha * (0.62 + Math.sin(time * star.twinkle + star.phase) * 0.38);
        ctx.fillStyle = 'rgba(218, 225, 235, ' + Math.max(0, alpha).toFixed(3) + ')';
        ctx.fillRect(x, y, star.size, star.size);
    });
    ctx.restore();
}

function drawStygianNightMoonGlow(ctx, state, width, height, time) {
    const moon = state.moon;
    if (!moon) return;

    const pulse = 0.72 + Math.sin(time * 0.42 + moon.phase) * 0.16 + Math.sin(time * 0.13) * 0.08;
    const driftX = Math.sin(time * 0.09) * width * 0.006;
    const driftY = Math.cos(time * 0.11) * height * 0.004;
    const x = moon.x + driftX;
    const y = moon.y + driftY;
    const radius = moon.radius * (1.00 + Math.sin(time * 0.18 + moon.phase) * 0.025);

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const glow = ctx.createRadialGradient(x, y, radius * 0.45, x, y, radius * 3.6);
    glow.addColorStop(0, 'rgba(220, 224, 226, ' + (0.075 * pulse).toFixed(3) + ')');
    glow.addColorStop(0.34, 'rgba(108, 127, 158, ' + (0.040 * pulse).toFixed(3) + ')');
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
}

function drawStygianNightClouds(ctx, state, settings, width, height, time) {
    const cloudLevel = getStygianNightRange(settings.clouds, 5, 0, 10);
    if (!cloudLevel || !state.cloudBands.length) return;

    const alphaScale = cloudLevel / 10;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.filter = 'blur(' + Math.max(8, Math.round(Math.min(width, height) * 0.014)) + 'px)';
    state.cloudBands.forEach((band, index) => {
        const travel = width + band.w * 2;
        const x = ((band.x + time * band.speed * width + travel) % travel) - band.w;
        const y = band.y + Math.sin(time * 0.07 + band.phase) * height * 0.012;
        const glow = ctx.createRadialGradient(x + band.w * 0.5, y, 0, x + band.w * 0.5, y, band.w * 0.62);
        const alpha = band.alpha * alphaScale * (0.72 + Math.sin(time * 0.19 + index) * 0.18);
        glow.addColorStop(0, 'rgba(134, 140, 158, ' + alpha.toFixed(3) + ')');
        glow.addColorStop(0.54, 'rgba(55, 62, 82, ' + (alpha * 0.52).toFixed(3) + ')');
        glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(x - band.w * 0.1, y - band.h, band.w * 1.2, band.h * 2);
    });
    ctx.restore();
}

function drawStygianNightShootingStars(ctx, state, width, height, dt, speed) {
    if (!Array.isArray(state.shootingStars)) return;

    const safeDt = Math.min(0.05, Math.max(0.001, dt)) * Math.max(0.8, speed);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.lineCap = 'round';
    state.shootingStars.forEach(star => {
        star.wait -= safeDt;
        if (star.wait > 0) return;

        star.age += safeDt;
        const progress = star.age / star.life;
        const x = star.startX + star.vx * star.age;
        const y = star.startY + star.vy * star.age;
        if (progress >= 1 || x > width + star.length || y > height * 0.62) {
            resetStygianNightShootingStar(star, width, height);
            return;
        }

        const velocityLength = Math.max(1, Math.sqrt(star.vx * star.vx + star.vy * star.vy));
        const tailX = x - (star.vx / velocityLength) * star.length;
        const tailY = y - (star.vy / velocityLength) * star.length;
        const alpha = star.alpha * Math.sin(Math.PI * Math.max(0, Math.min(1, progress)));
        const trail = ctx.createLinearGradient(tailX, tailY, x, y);
        trail.addColorStop(0, 'rgba(190, 204, 224, 0)');
        trail.addColorStop(0.70, 'rgba(195, 211, 235, ' + (alpha * 0.45).toFixed(3) + ')');
        trail.addColorStop(1, 'rgba(255, 255, 240, ' + alpha.toFixed(3) + ')');
        ctx.strokeStyle = trail;
        ctx.lineWidth = Math.max(1, Math.min(width, height) * 0.0020);
        ctx.beginPath();
        ctx.moveTo(tailX, tailY);
        ctx.lineTo(x, y);
        ctx.stroke();
    });
    ctx.restore();
}

function drawStygianNightWindSheets(ctx, state, settings, width, height, time) {
    const dustLevel = getStygianNightRange(settings.dust, 55, 0, 100);
    if (!dustLevel || !Array.isArray(state.windSheets)) return;

    const dustScale = dustLevel / 100;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.filter = 'blur(' + Math.max(10, Math.round(Math.min(width, height) * 0.018)) + 'px)';
    state.windSheets.forEach((sheet, index) => {
        const travel = width + sheet.w * 2;
        const x = ((sheet.x + time * sheet.speed * width + travel) % travel) - sheet.w;
        const y = sheet.y + Math.sin(time * 0.25 + sheet.phase) * height * 0.012;
        const alpha = sheet.alpha * dustScale * (0.78 + Math.sin(time * 0.34 + index) * 0.22);
        const band = ctx.createLinearGradient(x, y, x + sheet.w, y);
        band.addColorStop(0, 'rgba(145, 116, 72, 0)');
        band.addColorStop(0.34, 'rgba(170, 138, 86, ' + (alpha * 0.70).toFixed(3) + ')');
        band.addColorStop(0.62, 'rgba(212, 181, 122, ' + alpha.toFixed(3) + ')');
        band.addColorStop(1, 'rgba(145, 116, 72, 0)');
        ctx.fillStyle = band;
        ctx.fillRect(x, y - sheet.h * 0.5, sheet.w, sheet.h);
    });
    ctx.restore();
}

function drawStygianNightDust(ctx, state, settings, width, height, time) {
    const dustLevel = getStygianNightRange(settings.dust, 55, 0, 100);
    if (!dustLevel) return;

    const dustScale = dustLevel / 100;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    state.dust.forEach(particle => {
        const x = (particle.x + time * particle.speed + width + 40) % (width + 80) - 40;
        const y = particle.y + Math.sin(time * 0.45 + particle.phase) * 4;
        const alpha = particle.alpha * dustScale;
        ctx.fillStyle = 'rgba(190, 164, 118, ' + alpha.toFixed(3) + ')';
        ctx.beginPath();
        ctx.ellipse(x, y, particle.size * 1.8, particle.size, 0, 0, Math.PI * 2);
        ctx.fill();
    });
    ctx.restore();

    ctx.save();
    const haze = ctx.createLinearGradient(0, height * 0.58, 0, height);
    haze.addColorStop(0, 'rgba(91, 70, 43, 0)');
    haze.addColorStop(0.58, 'rgba(111, 82, 48, ' + (0.10 * dustScale).toFixed(3) + ')');
    haze.addColorStop(1, 'rgba(0, 0, 0, ' + (0.26 * dustScale).toFixed(3) + ')');
    ctx.fillStyle = haze;
    ctx.fillRect(0, height * 0.48, width, height * 0.52);
    ctx.restore();
}

function ensureStygianNightNoisePattern(ctx, state) {
    if (state.noisePattern) return;
    const tile = document.createElement('canvas');
    tile.width = 96;
    tile.height = 96;
    const tileCtx = tile.getContext('2d');
    const image = tileCtx.createImageData(tile.width, tile.height);
    for (let i = 0; i < image.data.length; i += 4) {
        const value = 110 + Math.floor(Math.random() * 70);
        image.data[i] = value;
        image.data[i + 1] = value;
        image.data[i + 2] = value;
        image.data[i + 3] = Math.random() > 0.52 ? 10 + Math.floor(Math.random() * 18) : 0;
    }
    tileCtx.putImageData(image, 0, 0);
    state.noisePattern = ctx.createPattern(tile, 'repeat');
}

function drawStygianNightGrain(ctx, state, width, height) {
    ensureStygianNightNoisePattern(ctx, state);
    if (!state.noisePattern) return;

    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = state.noisePattern;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
}

function drawStygianNightVignette(ctx, width, height) {
    ctx.save();
    const vignette = ctx.createRadialGradient(
        width * 0.52, height * 0.46, Math.min(width, height) * 0.12,
        width * 0.52, height * 0.46, Math.max(width, height) * 0.74
    );
    vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vignette.addColorStop(0.66, 'rgba(0, 0, 0, 0.10)');
    vignette.addColorStop(1, 'rgba(0, 0, 0, 0.54)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
}

// Hyborian Campfire screensaver - painterly raster canvas scene, no external vector assets.
function initHyborianCampState(settings, width, height) {
    const detail = Math.max(1, Math.min(10, parseInt(settings.detail, 10) || 6));
    const emberCount = Math.max(20, Math.min(180, parseInt(settings.embers, 10) || 80));
    const starCount = 28 + detail * 8;
    const brushCount = 80 + detail * 24;

    screensaverState.time = 0;
    screensaverState.hyborianCamp = {
        width,
        height,
        stars: [],
        flameParcels: [],
        embers: [],
        smoke: [],
        shadowCasters: [],
        ruins: [],
        campShapes: [],
        blades: [],
        brushMarks: [],
        noisePattern: null,
        physics: {
            time: 0,
            wind: 0,
            windTarget: 0,
            heat: 1,
            lightX: width * HYBORIAN_FIRE_BASE_X,
            lightY: height * HYBORIAN_FIRE_BASE_Y,
            lightIntensity: 1
        }
    };

    const state = screensaverState.hyborianCamp;
    for (let i = 0; i < starCount; i++) {
        state.stars.push({
            x: Math.random() * width,
            y: Math.random() * height * 0.58,
            size: 0.5 + Math.random() * 1.6,
            alpha: 0.25 + Math.random() * 0.6,
            phase: Math.random() * Math.PI * 2
        });
    }

    for (let i = 0; i < brushCount; i++) {
        state.brushMarks.push({
            x: Math.random() * width,
            y: height * (0.45 + Math.random() * 0.5),
            w: Math.min(width, height) * (0.025 + Math.random() * 0.16),
            h: Math.min(width, height) * (0.006 + Math.random() * 0.035),
            a: Math.random() * Math.PI,
            alpha: 0.018 + Math.random() * 0.055,
            tone: Math.random()
        });
    }

    for (let i = 0; i < emberCount; i++) {
        const ember = {};
        resetHyborianEmber(ember, width, height, Math.random() * 1.2);
        ember.age = Math.random() * ember.life;
        state.embers.push(ember);
    }

    const flameCount = 16 + detail * 3;
    for (let i = 0; i < flameCount; i++) {
        const parcel = {};
        resetHyborianFlameParcel(parcel, width, height, Math.random() * 1.1);
        parcel.age = Math.random() * parcel.life;
        seedHyborianFlameParcelPosition(parcel, width, height);
        state.flameParcels.push(parcel);
    }

    state.shadowCasters = [
        { x: width * 0.17, y: height * 0.74, w: width * 0.16, h: height * 0.055, lift: 0.2, opacity: 0.42 },
        { x: width * 0.33, y: height * 0.73, w: width * 0.10, h: height * 0.05, lift: 0.1, opacity: 0.30 },
        { x: width * 0.53, y: height * 0.78, w: width * 0.13, h: height * 0.05, lift: 0.05, opacity: 0.26 },
        { x: width * 0.82, y: height * 0.73, w: width * 0.19, h: height * 0.13, lift: 0.45, opacity: 0.48 },
        { x: width * 0.67, y: height * 0.78, w: width * 0.13, h: height * 0.055, lift: 0.18, opacity: 0.34 }
    ];

    const smokeCount = 5 + Math.floor(detail / 2);
    for (let i = 0; i < smokeCount; i++) {
        state.smoke.push({
            phase: Math.random() * Math.PI * 2,
            offset: (Math.random() - 0.5) * 34,
            width: 18 + Math.random() * 28,
            height: 80 + Math.random() * 90,
            alpha: 0.06 + Math.random() * 0.05,
            speed: 0.25 + Math.random() * 0.35
        });
    }

    const ruinCount = 2 + Math.floor(detail / 3);
    for (let i = 0; i < ruinCount; i++) {
        state.ruins.push({
            x: width * (0.08 + Math.random() * 0.22 + i * 0.03),
            y: height * (0.61 + Math.random() * 0.06),
            h: height * (0.08 + Math.random() * 0.07),
            w: Math.min(width, height) * (0.018 + Math.random() * 0.018),
            lean: (Math.random() - 0.5) * 0.18,
            broken: Math.random() > 0.4
        });
    }

    const campShapeCount = 2 + Math.floor(detail / 3);
    for (let i = 0; i < campShapeCount; i++) {
        state.campShapes.push({
            x: width * (0.66 + i * 0.12 + (Math.random() - 0.5) * 0.04),
            y: height * (0.69 + Math.random() * 0.04),
            w: Math.min(width, height) * (0.11 + Math.random() * 0.05),
            h: Math.min(width, height) * (0.06 + Math.random() * 0.04),
            alpha: 0.35 + Math.random() * 0.24,
            skew: (Math.random() - 0.5) * 0.2
        });
    }

    const bladeCount = 2 + Math.floor(detail / 4);
    for (let i = 0; i < bladeCount; i++) {
        state.blades.push({
            x: width * (0.28 + Math.random() * 0.45),
            y: height * (0.72 + Math.random() * 0.06),
            h: Math.min(width, height) * (0.10 + Math.random() * 0.06),
            lean: (Math.random() - 0.5) * 0.28,
            alpha: 0.24 + Math.random() * 0.2
        });
    }
}

function resetHyborianEmber(ember, width, height, ageScatter) {
    const base = Math.min(width, height);
    const fireX = width * HYBORIAN_FIRE_BASE_X;
    const fireY = height * HYBORIAN_FIRE_BASE_Y;
    ember.x = fireX + (Math.random() - 0.5) * base * 0.10;
    ember.y = fireY - base * 0.012 + Math.random() * base * 0.025;
    ember.vx = (Math.random() - 0.5) * base * 0.10;
    ember.vy = -(base * (0.16 + Math.random() * 0.30));
    ember.size = Math.max(0.8, base * (0.0014 + Math.random() * 0.0030));
    ember.life = 1.8 + Math.random() * 2.8;
    ember.age = Math.max(0, ageScatter || 0);
    ember.phase = Math.random() * Math.PI * 2;
    ember.mass = 0.45 + Math.random() * 0.9;
    ember.temperature = 0.75 + Math.random() * 0.25;
    ember.cooling = 0.16 + Math.random() * 0.22;
    ember.hue = Math.random() > 0.35 ? 'orange' : 'red';
    ember.spriteIndex = HYBORIAN_EMBER_SPRITES[Math.floor(Math.random() * HYBORIAN_EMBER_SPRITES.length)];
    ember.rotation = Math.random() * Math.PI * 2;
    ember.spin = (Math.random() - 0.5) * 1.8;
}

function resetHyborianFlameParcel(parcel, width, height, ageScatter) {
    const base = Math.min(width, height);
    const fireX = width * HYBORIAN_FIRE_BASE_X;
    const fireY = height * HYBORIAN_FIRE_BASE_Y;
    parcel.x = fireX + (Math.random() - 0.5) * base * 0.052;
    parcel.y = fireY + base * 0.018 - Math.random() * base * 0.020;
    parcel.baseX = parcel.x;
    parcel.baseY = fireY + base * (0.010 + Math.random() * 0.016);
    parcel.vx = (Math.random() - 0.5) * base * 0.024;
    parcel.vy = -(base * (0.030 + Math.random() * 0.060));
    parcel.radius = base * (0.006 + Math.random() * 0.013);
    parcel.life = 0.95 + Math.random() * 0.75;
    parcel.age = Math.max(0, ageScatter || 0);
    parcel.temperature = 0.86 + Math.random() * 0.14;
    parcel.mass = 0.4 + Math.random() * 0.75;
    parcel.phase = Math.random() * Math.PI * 2;
    parcel.spriteIndex = HYBORIAN_FLAME_SPRITES[Math.floor(Math.random() * HYBORIAN_FLAME_SPRITES.length)];
    parcel.rotation = (Math.random() - 0.5) * 0.34;
    parcel.spin = (Math.random() - 0.5) * 0.42;
    parcel.stretch = 0.45 + Math.random() * 0.52;
    parcel.scale = 0.62 + Math.random() * 0.40;
}

function seedHyborianFlameParcelPosition(parcel, width, height) {
    const base = Math.min(width, height);
    const progress = Math.max(0, Math.min(0.92, parcel.age / Math.max(0.001, parcel.life)));
    const plumeLean = Math.sin(parcel.phase * 1.7) * base * 0.018 * progress;
    parcel.x = parcel.baseX + plumeLean + (Math.random() - 0.5) * base * 0.010 * progress;
    parcel.y = parcel.baseY - base * (0.026 + progress * progress * 0.135);
    parcel.vy = -(base * (0.030 + progress * 0.075));
    parcel.vx = plumeLean * 0.18;
}

function drawHyborianCamp(ctx, settings, width, height, dt) {
    const state = screensaverState.hyborianCamp;
    if (!state) return;

    const speed = Math.max(0.22, (parseInt(settings.speed, 10) || 4) / 6);
    screensaverState.time += dt * speed;
    const t = screensaverState.time;
    const base = Math.min(width, height);
    const fireX = width * HYBORIAN_FIRE_BASE_X;
    const fireY = height * HYBORIAN_FIRE_BASE_Y;

    ensureHyborianNoisePattern(ctx, state);
    stepHyborianFirePhysics(state, settings, width, height, dt, speed, fireX, fireY, base);
    const hasBitmapBackground = drawHyborianBitmapBackground(ctx, width, height, t);
    if (!hasBitmapBackground) {
        drawHyborianSky(ctx, state, width, height, t);
        drawHyborianDunes(ctx, width, height, t);
        drawHyborianBrushTexture(ctx, state, width, height, t);
        drawHyborianAtmosphere(ctx, width, height, t);
        drawHyborianDistantCamp(ctx, state, width, height, t);
    } else {
        drawHyborianBitmapAtmosphere(ctx, width, height, t);
    }
    drawHyborianDynamicShadows(ctx, state, width, height, fireX, fireY, base, t);
    drawHyborianFireGlow(ctx, fireX, fireY, base, t, state.physics);
    drawHyborianSmoke(ctx, state, fireX, fireY, t, base);
    drawHyborianFlamePhysics(ctx, state, width, height);
    if (!hasBitmapBackground) {
        drawHyborianCampfire(ctx, fireX, fireY, base, t);
    }
    drawHyborianEmbers(ctx, state, width, height);
    drawHyborianGrain(ctx, state, width, height);
    drawHyborianVignette(ctx, width, height);
}

function hyborianTurbulence(x, y, time, phase) {
    return (
        Math.sin(x * 0.013 + time * 1.7 + phase) +
        Math.sin(y * 0.017 - time * 2.1 + phase * 0.7) * 0.65 +
        Math.sin((x + y) * 0.009 + time * 0.9 + phase * 1.9) * 0.35
    ) / 2;
}

function stepHyborianFirePhysics(state, settings, width, height, dt, speed, fireX, fireY, base) {
    const physics = state.physics;
    const safeDt = Math.min(0.04, Math.max(0.001, dt)) * speed;
    physics.time += safeDt;

    const windNoise = Math.sin(physics.time * 0.31) * 0.45 + Math.sin(physics.time * 0.73 + 1.7) * 0.28;
    physics.windTarget = windNoise * base * 0.085;
    physics.wind += (physics.windTarget - physics.wind) * Math.min(1, safeDt * 0.8);
    physics.heat += ((0.92 + Math.sin(physics.time * 7.2) * 0.08 + Math.sin(physics.time * 13.7) * 0.035) - physics.heat) * Math.min(1, safeDt * 8);
    physics.lightIntensity = Math.max(0.72, Math.min(1.28, physics.heat + Math.sin(physics.time * 19.5) * 0.045));
    physics.lightX = fireX + Math.sin(physics.time * 4.4) * base * 0.012 + physics.wind * 0.045;
    physics.lightY = fireY - base * (0.045 + physics.heat * 0.018);

    state.flameParcels.forEach(parcel => {
        parcel.age += safeDt;
        parcel.temperature = Math.max(0, parcel.temperature - safeDt * (0.82 + parcel.mass * 0.22));
        if (parcel.age > parcel.life || parcel.temperature <= 0.04 || parcel.y < fireY - base * 0.150) {
            resetHyborianFlameParcel(parcel, width, height, 0);
            return;
        }

        const rise = base * (0.13 + parcel.temperature * 0.20) / parcel.mass;
        const curl = hyborianTurbulence(parcel.x, parcel.y, physics.time, parcel.phase);
        const lateral = physics.wind * 0.22 + curl * base * 0.050 * parcel.temperature;
        parcel.vx += lateral * safeDt;
        parcel.vy -= rise * safeDt;
        parcel.vx *= Math.pow(0.35, safeDt);
        parcel.vy *= Math.pow(0.42, safeDt);
        parcel.x += parcel.vx * safeDt;
        parcel.y += parcel.vy * safeDt;
        parcel.baseX += (fireX - parcel.baseX) * Math.min(1, safeDt * 2.8);
        parcel.baseY += (fireY - parcel.baseY) * Math.min(1, safeDt * 2.8);
        parcel.radius += base * 0.004 * safeDt;
        parcel.phase += safeDt * (1.3 + parcel.temperature * 0.8);
        parcel.rotation += (parcel.spin + curl * 0.18) * safeDt;
    });

    state.embers.forEach(ember => {
        ember.age += safeDt;
        ember.temperature = Math.max(0, ember.temperature - ember.cooling * safeDt);
        ember.phase += safeDt * (2.2 + speed);

        const curl = hyborianTurbulence(ember.x, ember.y, physics.time, ember.phase);
        const buoyancy = -base * 0.30 * ember.temperature;
        const gravity = base * 0.13 * (1 - ember.temperature);
        const drag = Math.pow(0.34, safeDt / Math.max(0.35, ember.mass));
        ember.vx += (physics.wind * 0.28 + curl * base * 0.055) * safeDt;
        ember.vy += (buoyancy + gravity) * safeDt;
        ember.vx *= drag;
        ember.vy *= drag;
        ember.x += ember.vx * safeDt;
        ember.y += ember.vy * safeDt;
        ember.rotation += (ember.spin + curl * 0.18) * safeDt;

        if (ember.age > ember.life || ember.temperature <= 0.03 || ember.y < height * 0.16 || ember.y > height + 20 || Math.abs(ember.x - fireX) > base * 0.24) {
            resetHyborianEmber(ember, width, height, 0);
        }
    });
}

function drawHyborianDynamicShadows(ctx, state, width, height, fireX, fireY, base, time) {
    const physics = state.physics;
    const lightX = physics.lightX || fireX;
    const lightY = physics.lightY || fireY;
    const intensity = physics.lightIntensity || 1;

    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.filter = 'none';
    state.shadowCasters.forEach((caster, index) => {
        const dx = caster.x - lightX;
        const dy = caster.y - lightY;
        const dist = Math.max(40, Math.sqrt(dx * dx + dy * dy));
        const nx = dx / dist;
        const ny = dy / dist;
        const flicker = 0.88 + Math.sin(time * 8.5 + index * 1.9) * 0.08 + Math.sin(time * 17 + index) * 0.035;
        const length = Math.min(base * 0.42, (base * 0.20 + caster.h * 2.8) * flicker / Math.max(0.55, intensity));
        const spread = Math.max(caster.h * 0.75, caster.w * 0.18);
        const sx = caster.x + nx * length * 0.55;
        const sy = caster.y + ny * length * 0.30 + caster.lift * base * 0.02;

        const alpha = Math.max(0.04, caster.opacity * (1.26 - intensity) * 0.42 + caster.opacity * 0.12);
        const shadow = ctx.createRadialGradient(sx, sy, 0, sx + nx * length * 0.45, sy + ny * length * 0.14, length + spread);
        shadow.addColorStop(0, 'rgba(0, 0, 0, ' + alpha.toFixed(3) + ')');
        shadow.addColorStop(0.55, 'rgba(0, 0, 0, ' + (alpha * 0.54).toFixed(3) + ')');
        shadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = shadow;
        ctx.beginPath();
        ctx.ellipse(sx, sy, length, spread, Math.atan2(ny, nx), 0, Math.PI * 2);
        ctx.fill();
    });
    ctx.restore();
}

function drawHyborianFlamePhysics(ctx, state, width, height) {
    const physics = state.physics;
    const base = Math.min(width, height);
    const atlas = getHyborianFireVfxAtlasImage();
    const hasAtlas = !!(atlas && atlas.complete && atlas.naturalWidth && atlas.naturalHeight);

    if (hasAtlas) {
        drawHyborianAnchoredFlameSprites(ctx, atlas, state, width, height, base);
        return;
    }

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    state.flameParcels.forEach(parcel => {
        const progress = Math.max(0, Math.min(1, parcel.age / parcel.life));
        const life = Math.sin(progress * Math.PI);
        const heat = Math.max(0, parcel.temperature);
        const alpha = Math.min(0.72, heat * life * 0.68 * (physics.lightIntensity || 1));
        if (alpha <= 0.01) return;

        const rootX = parcel.baseX || parcel.x;
        const rootY = parcel.baseY || (height * HYBORIAN_FIRE_BASE_Y);
        const tipX = parcel.x;
        const tipY = parcel.y;
        const tongueH = rootY - tipY;
        if (tongueH < base * 0.026) return;
        const outerW = Math.max(base * 0.006, parcel.radius * (2.2 + heat * 2.7) * (1 - progress * 0.35));
        const sway = Math.sin(parcel.phase) * outerW * 0.85;
        const flame = ctx.createLinearGradient(rootX, rootY, tipX, tipY);
        flame.addColorStop(0, 'rgba(163, 37, 13, ' + (alpha * 0.34).toFixed(3) + ')');
        flame.addColorStop(0.22, 'rgba(239, 78, 19, ' + (alpha * 0.86).toFixed(3) + ')');
        flame.addColorStop(0.62, 'rgba(255, 175, 56, ' + (alpha * 0.72).toFixed(3) + ')');
        flame.addColorStop(1, 'rgba(255, 230, 160, ' + (alpha * 0.10).toFixed(3) + ')');
        ctx.strokeStyle = flame;
        ctx.lineWidth = Math.max(1.1, outerW * 0.54);
        ctx.beginPath();
        ctx.moveTo(rootX, rootY);
        ctx.bezierCurveTo(
            rootX - outerW * 0.52 + sway * 0.20,
            rootY - tongueH * 0.35,
            tipX - outerW * 0.35 + sway,
            tipY + tongueH * 0.22,
            tipX,
            tipY
        );
        ctx.stroke();

        if (heat > 0.58 && progress > 0.12 && progress < 0.72) {
            ctx.strokeStyle = 'rgba(255, 211, 104, ' + Math.min(0.30, alpha * 0.36).toFixed(3) + ')';
            ctx.lineWidth = Math.max(0.65, outerW * 0.20);
            ctx.beginPath();
            ctx.moveTo(rootX + outerW * 0.08, rootY - tongueH * 0.08);
            ctx.bezierCurveTo(rootX + sway * 0.14, rootY - tongueH * 0.40, tipX + sway * 0.20, tipY + tongueH * 0.28, tipX, tipY + tongueH * 0.10);
            ctx.stroke();
        }

        for (let cell = 0; cell < 3; cell++) {
            const p = 0.42 + cell * 0.16 + Math.sin(parcel.phase + cell * 1.7) * 0.020;
            const cellX = rootX + (tipX - rootX) * p + sway * Math.sin(p * Math.PI) * 0.52;
            const cellY = rootY - tongueH * p;
            const cellW = outerW * (0.42 - cell * 0.055);
            const cellH = Math.max(base * 0.006, tongueH * (0.070 - cell * 0.008));
            const cellAlpha = alpha * (0.20 - cell * 0.030);
            ctx.fillStyle = cell === 2
                ? 'rgba(255, 201, 86, ' + cellAlpha.toFixed(3) + ')'
                : 'rgba(231, 77, 20, ' + cellAlpha.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(cellX, cellY, cellW, cellH, Math.sin(parcel.phase + cell) * 0.18, 0, Math.PI * 2);
            ctx.fill();
        }
    });

    ctx.restore();
}

function drawHyborianAnchoredFlameSprites(ctx, atlas, state, width, height, base) {
    const physics = state.physics || {};
    const time = physics.time || screensaverState.time || 0;
    const fireX = width * HYBORIAN_FIRE_BASE_X;
    const fireY = height * HYBORIAN_FIRE_BASE_Y;
    const heat = Math.max(0.72, Math.min(1.24, physics.lightIntensity || 1));
    const wind = Math.max(-base * 0.04, Math.min(base * 0.04, physics.wind || 0));
    const sprites = [0, 1, 2, 3];

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.imageSmoothingEnabled = true;
    for (let i = 0; i < 3; i++) {
        const phase = time * (1.15 + i * 0.19) + i * 2.3;
        const spriteIndex = sprites[(Math.floor(time * 1.35 + i) + sprites.length) % sprites.length];
        const flameH = base * (0.178 + i * 0.024) * (0.96 + Math.sin(phase) * 0.045 + heat * 0.045);
        const flameW = flameH * (0.54 + i * 0.035);
        const x = fireX + (i - 1) * base * 0.018 + wind * 0.030 + Math.sin(phase * 1.3) * base * 0.006;
        const y = fireY + base * 0.020 + Math.cos(phase) * base * 0.003;
        const alpha = Math.min(0.78, (0.66 - i * 0.080) * heat);
        drawHyborianAtlasSprite(ctx, atlas, spriteIndex, x, y, flameW, flameH, Math.sin(phase) * 0.035, alpha, 0.5, 0.90);
    }
    ctx.restore();
}

function getHyborianCampBackgroundImage() {
    if (hyborianCampBackgroundImage) return hyborianCampBackgroundImage;
    const image = new Image();
    image.decoding = 'async';
    image.loading = 'eager';
    image.src = HYBORIAN_CAMP_BACKGROUND_SRC;
    hyborianCampBackgroundImage = image;
    return image;
}

function getHyborianFireVfxAtlasImage() {
    if (hyborianFireVfxAtlasImage) return hyborianFireVfxAtlasImage;
    const image = new Image();
    image.decoding = 'async';
    image.loading = 'eager';
    image.src = HYBORIAN_FIRE_VFX_ATLAS_SRC;
    hyborianFireVfxAtlasImage = image;
    return image;
}

function drawHyborianAtlasSprite(ctx, image, spriteIndex, x, y, drawW, drawH, rotation, alpha, anchorX, anchorY) {
    if (!image || !image.complete || !image.naturalWidth || !image.naturalHeight) return false;
    const columns = 4;
    const rows = 4;
    const safeIndex = Math.max(0, Math.min(columns * rows - 1, spriteIndex || 0));
    const cellW = image.naturalWidth / columns;
    const cellH = image.naturalHeight / rows;
    const sx = (safeIndex % columns) * cellW;
    const sy = Math.floor(safeIndex / columns) * cellH;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation || 0);
    ctx.globalAlpha = Math.max(0, Math.min(1, ctx.globalAlpha * alpha));
    ctx.drawImage(image, sx, sy, cellW, cellH, -drawW * (anchorX ?? 0.5), -drawH * (anchorY ?? 0.5), drawW, drawH);
    ctx.restore();
    return true;
}

function drawHyborianBitmapBackground(ctx, width, height, time) {
    const image = getHyborianCampBackgroundImage();
    if (!image.complete || !image.naturalWidth || !image.naturalHeight) return false;

    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const sw = width / scale;
    const sh = height / scale;
    const sx = Math.max(0, Math.min(image.naturalWidth - sw, (image.naturalWidth - sw) * 0.5));
    const sy = Math.max(0, Math.min(image.naturalHeight - sh, (image.naturalHeight - sh) * 0.54));

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);
    ctx.restore();
    return true;
}

function drawHyborianBitmapAtmosphere(ctx, width, height, time) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.filter = 'none';
    const lowGlow = ctx.createRadialGradient(width * 0.5, height * 0.78, 0, width * 0.5, height * 0.78, Math.min(width, height) * 0.36);
    lowGlow.addColorStop(0, 'rgba(190, 76, 24, 0.12)');
    lowGlow.addColorStop(0.42, 'rgba(92, 38, 18, 0.055)');
    lowGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = lowGlow;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();

    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    for (let i = 0; i < 4; i++) {
        const x = width * (0.38 + i * 0.07) + Math.sin(time * 0.18 + i) * 22;
        const y = height * (0.34 + i * 0.04);
        const r = Math.min(width, height) * (0.18 + i * 0.025);
        const haze = ctx.createRadialGradient(x, y, 0, x, y, r);
        haze.addColorStop(0, 'rgba(82, 62, 48, 0.055)');
        haze.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = haze;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}

function ensureHyborianNoisePattern(ctx, state) {
    if (state.noisePattern) return;
    const tile = document.createElement('canvas');
    tile.width = 96;
    tile.height = 96;
    const tileCtx = tile.getContext('2d');
    const image = tileCtx.createImageData(tile.width, tile.height);
    for (let i = 0; i < image.data.length; i += 4) {
        const v = Math.floor(Math.random() * 255);
        image.data[i] = v;
        image.data[i + 1] = v;
        image.data[i + 2] = v;
        image.data[i + 3] = 18 + Math.floor(Math.random() * 38);
    }
    tileCtx.putImageData(image, 0, 0);
    state.noisePattern = ctx.createPattern(tile, 'repeat');
}

function drawHyborianSky(ctx, state, width, height, time) {
    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, '#03030a');
    sky.addColorStop(0.35, '#09070d');
    sky.addColorStop(0.68, '#1b0f0a');
    sky.addColorStop(1, '#070302');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.filter = 'blur(0.3px)';
    state.stars.forEach((star, i) => {
        const alpha = star.alpha * (0.45 + Math.sin(time * 1.1 + star.phase + i) * 0.18);
        ctx.fillStyle = 'rgba(236, 223, 191, ' + Math.max(0.05, alpha).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(star.x, star.y, star.size, 0, Math.PI * 2);
        ctx.fill();
    });
    ctx.restore();

    const moonX = width * 0.78;
    const moonY = height * 0.19;
    const moonR = Math.min(width, height) * 0.045;
    const moonGlow = ctx.createRadialGradient(moonX, moonY, 0, moonX, moonY, moonR * 4.2);
    moonGlow.addColorStop(0, 'rgba(216, 194, 150, 0.42)');
    moonGlow.addColorStop(0.35, 'rgba(126, 95, 70, 0.12)');
    moonGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = moonGlow;
    ctx.fillRect(moonX - moonR * 5, moonY - moonR * 5, moonR * 10, moonR * 10);
    ctx.filter = 'blur(1.2px)';
    ctx.fillStyle = 'rgba(213, 192, 149, 0.58)';
    ctx.beginPath();
    ctx.arc(moonX, moonY, moonR, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#03030a';
    ctx.beginPath();
    ctx.arc(moonX + moonR * 0.42, moonY - moonR * 0.05, moonR * 0.96, 0, Math.PI * 2);
    ctx.fill();
    ctx.filter = 'none';
}

function drawHyborianDunes(ctx, width, height, time) {
    const horizon = height * 0.64;
    ctx.fillStyle = '#100806';
    ctx.beginPath();
    ctx.moveTo(0, horizon + height * 0.05);
    ctx.quadraticCurveTo(width * 0.24, horizon - height * 0.05, width * 0.52, horizon + height * 0.03);
    ctx.quadraticCurveTo(width * 0.78, horizon + height * 0.09, width, horizon - height * 0.01);
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    ctx.fill();

    const dune = ctx.createLinearGradient(0, horizon, 0, height);
    dune.addColorStop(0, '#22100a');
    dune.addColorStop(0.5, '#160906');
    dune.addColorStop(1, '#060302');
    ctx.fillStyle = dune;
    ctx.beginPath();
    ctx.moveTo(0, horizon + height * 0.16);
    ctx.quadraticCurveTo(width * 0.22, horizon + height * 0.05 + Math.sin(time * 0.25) * 4, width * 0.55, horizon + height * 0.13);
    ctx.quadraticCurveTo(width * 0.82, horizon + height * 0.22, width, horizon + height * 0.10);
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    ctx.fill();
}

function drawHyborianBrushTexture(ctx, state, width, height, time) {
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    state.brushMarks.forEach(mark => {
        ctx.save();
        ctx.translate(mark.x + Math.sin(time * 0.1 + mark.tone) * 2, mark.y);
        ctx.rotate(mark.a);
        const warm = mark.tone > 0.55;
        ctx.fillStyle = warm
            ? 'rgba(94, 44, 22, ' + mark.alpha.toFixed(3) + ')'
            : 'rgba(16, 10, 8, ' + (mark.alpha * 1.4).toFixed(3) + ')';
        ctx.beginPath();
        ctx.ellipse(0, 0, mark.w, mark.h, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    });
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();
}

function drawHyborianAtmosphere(ctx, width, height, time) {
    ctx.save();
    ctx.filter = 'blur(18px)';
    for (let i = 0; i < 7; i++) {
        const x = width * (0.08 + i * 0.15) + Math.sin(time * 0.12 + i) * 28;
        const y = height * (0.42 + (i % 3) * 0.07);
        const r = Math.min(width, height) * (0.16 + (i % 2) * 0.05);
        const haze = ctx.createRadialGradient(x, y, 0, x, y, r);
        haze.addColorStop(0, 'rgba(116, 76, 50, 0.055)');
        haze.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = haze;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}

function drawHyborianDistantCamp(ctx, state, width, height, time) {
    ctx.save();
    ctx.filter = 'blur(1.8px)';
    ctx.fillStyle = 'rgba(5, 3, 2, 0.72)';
    ctx.strokeStyle = 'rgba(7, 4, 3, 0.65)';

    state.ruins.forEach(ruin => {
        ctx.save();
        ctx.translate(ruin.x, ruin.y);
        ctx.rotate(ruin.lean);
        ctx.beginPath();
        ctx.moveTo(-ruin.w * 0.5, 0);
        ctx.lineTo(-ruin.w * 0.35, -ruin.h * 0.82);
        ctx.lineTo(ruin.w * 0.1, -ruin.h);
        ctx.lineTo(ruin.w * 0.5, ruin.broken ? -ruin.h * 0.22 : -ruin.h * 0.72);
        ctx.lineTo(ruin.w * 0.45, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    });

    state.campShapes.forEach(shape => {
        ctx.save();
        ctx.translate(shape.x, shape.y);
        ctx.transform(1, 0, shape.skew, 1, 0, 0);
        const body = ctx.createRadialGradient(0, -shape.h * 0.35, 0, 0, 0, shape.w);
        body.addColorStop(0, 'rgba(35, 18, 11, ' + shape.alpha.toFixed(3) + ')');
        body.addColorStop(1, 'rgba(6, 3, 2, 0.05)');
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.moveTo(-shape.w * 0.62, 0);
        ctx.quadraticCurveTo(-shape.w * 0.18, -shape.h * 0.92, shape.w * 0.04, -shape.h);
        ctx.quadraticCurveTo(shape.w * 0.32, -shape.h * 0.45, shape.w * 0.6, 0);
        ctx.quadraticCurveTo(0, shape.h * 0.08, -shape.w * 0.62, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    });

    ctx.filter = 'blur(1px)';
    state.blades.forEach((blade, index) => {
        const sway = Math.sin(time * 0.7 + index) * 0.015;
        ctx.save();
        ctx.translate(blade.x, blade.y);
        ctx.rotate(blade.lean + sway);
        ctx.fillStyle = 'rgba(8, 4, 3, ' + blade.alpha.toFixed(3) + ')';
        ctx.beginPath();
        ctx.moveTo(0, -blade.h);
        ctx.lineTo(-3, -blade.h * 0.08);
        ctx.lineTo(1.8, 0);
        ctx.lineTo(3, -blade.h * 0.08);
        ctx.closePath();
        ctx.fill();
        ctx.fillRect(-10, -blade.h * 0.25, 20, 2.5);
        ctx.restore();
    });

    ctx.restore();
}

function drawHyborianFireGlow(ctx, x, y, base, time, physics) {
    const intensity = physics?.lightIntensity || 1;
    const lightX = physics?.lightX || x;
    const lightY = physics?.lightY || y;
    const pulse = (0.90 + Math.sin(time * 7) * 0.04) * intensity;
    const glow = ctx.createRadialGradient(lightX, lightY, base * 0.03, lightX, lightY, base * 0.52 * pulse);
    glow.addColorStop(0, 'rgba(255, 178, 67, ' + Math.min(0.54, 0.40 * intensity).toFixed(3) + ')');
    glow.addColorStop(0.24, 'rgba(186, 67, 24, ' + Math.min(0.30, 0.22 * intensity).toFixed(3) + ')');
    glow.addColorStop(0.58, 'rgba(72, 25, 15, ' + Math.min(0.16, 0.11 * intensity).toFixed(3) + ')');
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, x * 2, y + base * 0.28);
}

function drawHyborianSmoke(ctx, state, x, y, time, base) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.filter = 'blur(3.5px)';
    state.smoke.forEach((wisp, i) => {
        const drift = Math.sin(time * wisp.speed + wisp.phase) * wisp.width;
        const startX = x + wisp.offset + Math.sin(time + i) * 8;
        const startY = y - base * 0.09;
        const endY = startY - wisp.height;
        ctx.strokeStyle = 'rgba(96, 86, 72, ' + wisp.alpha.toFixed(3) + ')';
        ctx.lineWidth = Math.max(2, base * 0.006);
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.bezierCurveTo(
            startX + drift * 0.4,
            startY - wisp.height * 0.28,
            startX - drift * 0.7,
            startY - wisp.height * 0.62,
            startX + drift,
            endY
        );
        ctx.stroke();
    });
    ctx.restore();
}

function drawHyborianCampfire(ctx, x, y, base, time) {
    const scale = Math.max(0.7, base / 720);
    const logW = base * 0.13;
    const logH = base * 0.018;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-0.15);
    ctx.fillStyle = '#1a0b05';
    ctx.fillRect(-logW * 0.5, -logH * 0.5, logW, logH);
    ctx.restore();

    ctx.save();
    ctx.translate(x, y + base * 0.004);
    ctx.rotate(0.18);
    ctx.fillStyle = '#271007';
    ctx.fillRect(-logW * 0.5, -logH * 0.5, logW, logH);
    ctx.restore();

    ctx.save();
    ctx.filter = 'blur(3px)';
    for (let i = 0; i < 18; i++) {
        const phase = time * (5.5 + (i % 4)) + i * 1.37;
        const h = base * (0.075 + (i % 5) * 0.018) + Math.sin(phase) * base * 0.012;
        const w = base * (0.018 + (i % 4) * 0.008);
        const ox = Math.sin(phase * 0.7) * base * 0.022 + (i - 9) * base * 0.003;
        const color = i % 3 === 0
            ? 'rgba(255, 221, 132, 0.36)'
            : (i % 3 === 1 ? 'rgba(236, 108, 36, 0.42)' : 'rgba(150, 36, 19, 0.38)');
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.ellipse(x + ox, y - h * 0.45, w, h, Math.sin(phase) * 0.22, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();

    const coalGlow = ctx.createRadialGradient(x, y, 0, x, y, base * 0.09 * scale);
    coalGlow.addColorStop(0, 'rgba(255, 96, 32, 0.82)');
    coalGlow.addColorStop(0.5, 'rgba(132, 29, 13, 0.55)');
    coalGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = coalGlow;
    ctx.beginPath();
    ctx.ellipse(x, y + base * 0.01, base * 0.09, base * 0.035, 0, 0, Math.PI * 2);
    ctx.fill();
}

function drawHyborianEmbers(ctx, state, width, height) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.lineCap = 'round';
    const stride = state.embers.length > 80 ? 2 : 1;
    state.embers.forEach((ember, index) => {
        if (stride > 1 && index % stride !== 0 && ember.temperature < 0.72) return;
        const life = Math.max(0, 1 - ember.age / ember.life);
        const heat = Math.max(0, ember.temperature || 0);
        const alpha = Math.min(0.88, life * heat * 0.86);
        const r = ember.size * (0.75 + heat * 0.9 + (1 - life) * 0.55);
        if (alpha <= 0.01) return;

        ctx.strokeStyle = 'rgba(255, 118, 32, ' + (alpha * 0.30).toFixed(3) + ')';
        ctx.lineWidth = Math.max(0.55, r * 0.22);
        ctx.beginPath();
        ctx.moveTo(ember.x, ember.y);
        ctx.lineTo(ember.x - ember.vx * 0.075, ember.y - ember.vy * 0.075);
        ctx.stroke();

        ctx.fillStyle = 'rgba(255, 106, 28, ' + (alpha * 0.28).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(ember.x, ember.y, Math.max(1.15, r * 0.74), 0, Math.PI * 2);
        ctx.fill();

        if (heat > 0.42 && life > 0.25) {
            ctx.fillStyle = 'rgba(255, 206, 118, ' + Math.min(0.74, alpha * 0.82).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(ember.x, ember.y, Math.max(0.48, r * 0.30), 0, Math.PI * 2);
            ctx.fill();
        }
    });
    ctx.restore();
}

function drawHyborianGrain(ctx, state, width, height) {
    if (!state.noisePattern) return;
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = 0.19;
    ctx.fillStyle = state.noisePattern;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();
}

function drawHyborianVignette(ctx, width, height) {
    const vignette = ctx.createRadialGradient(width * 0.5, height * 0.72, Math.min(width, height) * 0.1, width * 0.5, height * 0.5, Math.max(width, height) * 0.78);
    vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vignette.addColorStop(0.58, 'rgba(0, 0, 0, 0.12)');
    vignette.addColorStop(1, 'rgba(0, 0, 0, 0.62)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);
}

// === STAR WARS SCREENSAVERS ===

// Death Star — 1977 Larry Cuba vector graphics style: white lines on black
function drawDeathStar(ctx, settings, width, height) {
    screensaverState.time += 0.016 * settings.speed;
    screensaverState.rotY += 0.003 * settings.speed;  // Y-axis spin
    screensaverState.rotX += 0.0011 * settings.speed;  // X-axis tilt
    var ds = screensaverState.ds;
    var rY = screensaverState.rotY;
    var rX = screensaverState.rotX;

    // Precompute rotation matrix: rotate Y then X
    var cosY = Math.cos(rY), sinY = Math.sin(rY);
    var cosX = Math.cos(rX), sinX = Math.sin(rX);
    // Combined rotation: first Y-axis, then X-axis
    // | cosY    0   sinY |     | 1   0     0    |
    // | 0       1   0    |  x  | 0  cosX -sinX  |
    // |-sinY    0   cosY |     | 0  sinX  cosX  |
    var rot = function(x, y, z) {
        // Y-axis rotation
        var x1 = x * cosY + z * sinY;
        var y1 = y;
        var z1 = -x * sinY + z * cosY;
        // X-axis rotation
        return {
            x: x1,
            y: y1 * cosX - z1 * sinX,
            z: y1 * sinX + z1 * cosX
        };
    };

    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);

    // Drift Death Star slowly
    ds.x += ds.vx;
    ds.y += ds.vy;
    if (ds.x < width * 0.3 || ds.x > width * 0.7) ds.vx *= -1;
    if (ds.y < height * 0.3 || ds.y > height * 0.7) ds.vy *= -1;

    var R = Math.min(width, height) * 0.32;
    var segs = 48;

    ctx.save();
    ctx.translate(ds.x, ds.y);

    // Clip to sphere outline
    ctx.save();
    ctx.beginPath();
    for (var ci = 0; ci <= segs; ci++) {
        var ca = (ci / segs) * Math.PI * 2;
        if (ci === 0) ctx.moveTo(Math.cos(ca) * R, Math.sin(ca) * R);
        else ctx.lineTo(Math.cos(ca) * R, Math.sin(ca) * R);
    }
    ctx.clip();

    // --- Latitude rings (rotated in 3D, drawn as straight segments) ---
    var latCount = 14;
    var ringSegs = 32;
    for (var lat = 1; lat < latCount; lat++) {
        var t = (lat / latCount) * Math.PI;
        var latY = -Math.cos(t);
        var latR = Math.sin(t);
        if (latR < 0.02) continue;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        var lStarted = false;
        for (var ri = 0; ri <= ringSegs; ri++) {
            var ra = (ri / ringSegs) * Math.PI * 2;
            var p = rot(latR * Math.sin(ra), latY, latR * Math.cos(ra));
            if (p.z < 0) { lStarted = false; continue; }
            if (!lStarted) { ctx.moveTo(p.x * R, p.y * R); lStarted = true; }
            else ctx.lineTo(p.x * R, p.y * R);
        }
        ctx.stroke();
    }

    // --- Meridian lines (longitude, rotated in 3D) ---
    var merCount = 12;
    var merSegs = 30;
    for (var mer = 0; mer < merCount; mer++) {
        var merAngle = mer * (Math.PI * 2 / merCount);
        var cosM = Math.cos(merAngle);
        var sinM = Math.sin(merAngle);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        var started = false;
        for (var s = 0; s <= merSegs; s++) {
            var theta = (s / merSegs) * Math.PI;
            var my = -Math.cos(theta);
            var mRing = Math.sin(theta);
            var p = rot(mRing * sinM, my, mRing * cosM);
            if (p.z < 0) { started = false; continue; }
            if (!started) { ctx.moveTo(p.x * R, p.y * R); started = true; }
            else ctx.lineTo(p.x * R, p.y * R);
        }
        ctx.stroke();
    }

    // --- Equatorial trench (a ring at the equator, rotated in 3D) ---
    var trenchOffsets = [0, -0.02, 0.02];
    var trenchAlphas = [0.9, 0.4, 0.4];
    var trenchWidths = [1.5, 0.7, 0.7];
    for (var ti = 0; ti < 3; ti++) {
        var tOff = trenchOffsets[ti];
        ctx.strokeStyle = 'rgba(255, 255, 255, ' + trenchAlphas[ti] + ')';
        ctx.lineWidth = trenchWidths[ti];
        ctx.beginPath();
        var tStarted = false;
        for (var ei = 0; ei <= ringSegs; ei++) {
            var ea = (ei / ringSegs) * Math.PI * 2;
            var p = rot(Math.sin(ea), tOff, Math.cos(ea));
            if (p.z < 0) { tStarted = false; continue; }
            if (!tStarted) { ctx.moveTo(p.x * R, p.y * R); tStarted = true; }
            else ctx.lineTo(p.x * R, p.y * R);
        }
        ctx.stroke();
    }

    // --- Superlaser dish (concave — sinks into the sphere) ---
    // Dish position on unit sphere (fixed, rotation applied via rot())
    var dishTheta = 0.65; // polar angle from north pole
    var dishPhi = 0.5;    // fixed longitude (rotation handles spin)
    var dishCX = Math.sin(dishTheta) * Math.sin(dishPhi);
    var dishCY = -Math.cos(dishTheta);
    var dishCZ = Math.sin(dishTheta) * Math.cos(dishPhi);
    // Rotate dish center
    var dcR = rot(dishCX, dishCY, dishCZ);

    if (dcR.z > -0.15) {
        // Normal = dish center direction (outward from sphere center)
        var nX = dcR.x, nY = dcR.y, nZ = dcR.z;
        // Build tangent frame U, V perpendicular to normal
        var uX = nZ, uY = 0, uZ = -nX;
        var uLen = Math.sqrt(uX * uX + uZ * uZ);
        if (uLen < 0.001) { uX = 1; uZ = 0; uLen = 1; }
        uX /= uLen; uZ /= uLen;
        var vX = nY * uZ - nZ * uY;
        var vY = nZ * uX - nX * uZ;
        var vZ = nX * uY - nY * uX;

        var dishAngR = 0.32;  // angular radius of dish rim on sphere
        var dishDepth = 0.12; // how far center sinks inward (fraction of R)
        var dishSegs = 16;
        var dishAlpha = Math.max(0.15, Math.min(0.7, dcR.z + 0.3));

        // Get a dish point: at angular distance angR from dish center,
        // with depth sinking toward sphere center for inner rings
        var dishPoint = function(angR, angle, depth) {
            var pSin = Math.sin(angR), pCos = Math.cos(angR);
            var cosA = Math.cos(angle), sinA = Math.sin(angle);
            // Point on sphere surface
            var sx = nX * pCos + (uX * cosA + vX * sinA) * pSin;
            var sy = nY * pCos + (uY * cosA + vY * sinA) * pSin;
            var sz = nZ * pCos + (uZ * cosA + vZ * sinA) * pSin;
            // Push inward along normal by depth amount (concave)
            sx -= nX * depth;
            sy -= nY * depth;
            sz -= nZ * depth;
            return { x: sx, y: sy, z: sz };
        };

        // Draw concentric rings at increasing depth
        var ringCount = 5;
        for (var ringI = 0; ringI < ringCount; ringI++) {
            var frac = ringI / (ringCount - 1); // 0 = outer rim, 1 = center
            var ringAngR = dishAngR * (1 - frac);
            var ringDepth = dishDepth * frac * frac; // quadratic for bowl shape
            var ringAlpha = dishAlpha * (1 - frac * 0.3);
            var ringLw = ringI === 0 ? 1 : 0.7;

            if (ringAngR < 0.01) continue;
            ctx.strokeStyle = 'rgba(255, 255, 255, ' + ringAlpha + ')';
            ctx.lineWidth = ringLw;
            ctx.beginPath();
            var rStarted = false;
            var fPx, fPy, fVis = false;
            for (var di = 0; di <= dishSegs; di++) {
                var da = (di / dishSegs) * Math.PI * 2;
                var dp = dishPoint(ringAngR, da, ringDepth);
                if (dp.z < 0) { rStarted = false; continue; }
                var px = dp.x * R, py = dp.y * R;
                if (di === 0) { fPx = px; fPy = py; fVis = true; }
                if (!rStarted) { ctx.moveTo(px, py); rStarted = true; }
                else ctx.lineTo(px, py);
            }
            if (rStarted && fVis) ctx.lineTo(fPx, fPy);
            ctx.stroke();
        }

        // Spokes from rim to sunken center (4 lines showing depth)
        var centerP = dishPoint(0, 0, dishDepth);
        if (centerP.z > 0) {
            ctx.strokeStyle = 'rgba(255, 255, 255, ' + (dishAlpha * 0.5) + ')';
            ctx.lineWidth = 0.6;
            for (var sp = 0; sp < 4; sp++) {
                var spA = sp * (Math.PI / 2);
                var rimP = dishPoint(dishAngR, spA, 0);
                if (rimP.z > 0) {
                    ctx.beginPath();
                    ctx.moveTo(centerP.x * R, centerP.y * R);
                    ctx.lineTo(rimP.x * R, rimP.y * R);
                    ctx.stroke();
                }
            }
        }
    }

    ctx.restore(); // remove clip

    // --- Outer sphere outline (straight line segments) ---
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (var oi = 0; oi <= segs; oi++) {
        var oa = (oi / segs) * Math.PI * 2;
        if (oi === 0) ctx.moveTo(Math.cos(oa) * R, Math.sin(oa) * R);
        else ctx.lineTo(Math.cos(oa) * R, Math.sin(oa) * R);
    }
    ctx.stroke();

    ctx.restore();
}

// === IDLE DETECTION ===

/**
 * Setup idle detection for screensaver
 */
function setupIdleDetection() {
    const events = ['mousedown', 'mousemove', 'keydown', 'scroll', 'touchstart', 'click'];

    events.forEach(event => {
        document.addEventListener(event, handleUserActivity, { passive: true });
    });

    // Start idle timer
    resetIdleTimer();
}

/**
 * Handle user activity
 */
function handleUserActivity() {
    lastActivityTime = Date.now();

    if (screensaverActive) {
        stopScreensaver();
    }
}

/**
 * Reset idle timer
 */
function resetIdleTimer() {
    if (idleTimer) {
        clearInterval(idleTimer);
    }

    const settings = normalizeScreensaverSettings(getEffectiveScreensaverSettings());

    if (settings.type === 'none') return;

    idleTimer = setInterval(() => {
        const idleTime = (Date.now() - lastActivityTime) / 1000;
        if (idleTime >= settings.wait && !screensaverActive && !document.hidden) {
            startScreensaver();
        }
    }, 1000);
}

// Initialize screensaver when DOM is ready AND appStorage IDB is loaded
function _initScreensaverAfterReady() {
    var readyP = (window.appStorage && window.appStorage.ready)
        ? window.appStorage.ready : Promise.resolve();
    readyP.then(function () { setTimeout(initScreensaverSettings, 50); });
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _initScreensaverAfterReady);
} else {
    _initScreensaverAfterReady();
}

window.addEventListener('roomApplied', () => {
    stopPreviewAnimation();
    if (screensaverActive) finalizeStopScreensaver();
    loadScreensaverSettings();
    lastActivityTime = Date.now();
    resetIdleTimer();
});

// Handle window resize for screensaver
window.addEventListener('resize', () => {
    if (screensaverActive) {
        const canvas = document.getElementById('screensaverCanvas');
        if (canvas) {
            canvas.width = window.innerWidth;
            canvas.height = window.innerHeight;
        }
    }
});

const AMBIENT_SPACE_DRIFT_ANGLE = Math.PI + 0.09;
const AMBIENT_SPACE_DRIFT_SPREAD = 0.16;
const AMBIENT_SPACE_STAR_COUNT = 180;
const AMBIENT_SPACE_STAR_MARGIN = 0.035;
const AMBIENT_SPACE_MAX_OBJECTS = 3;
const AMBIENT_SPACE_MAX_NEBULAS = 2;
const AMBIENT_SPACE_LIGHT_X = -0.68;
const AMBIENT_SPACE_LIGHT_Y = -0.52;

function initAmbientSpaceState(settings, width, height) {
    screensaverState.ambientSpeed = Math.max(0.7, (settings.speed || 5) / 5);
    screensaverState.ambientTime = 0;
    screensaverState.stars = [];
    screensaverState.nebulas = [];
    screensaverState.objects = [];

    for (let i = 0; i < AMBIENT_SPACE_STAR_COUNT; i++) {
        screensaverState.stars.push(createAmbientSpaceStar(width, height, false));
    }

    let nebulaCount = width < 1000 ? 1 : 1 + (Math.random() < 0.28 ? 1 : 0);
    nebulaCount = Math.min(AMBIENT_SPACE_MAX_NEBULAS, nebulaCount);
    for (let i = 0; i < nebulaCount; i++) {
        screensaverState.nebulas.push(createAmbientSpaceNebula(width, height, false));
    }

    const objectCount = width < 900 ? 2 : AMBIENT_SPACE_MAX_OBJECTS;
    for (let i = 0; i < objectCount; i++) {
        screensaverState.objects.push(createAmbientSpaceObject(width, height, pickAmbientSpaceObjectType(i), false));
    }
}

function pickAmbientSpaceObjectType(index) {
    if (index === 0) return 'planet';
    if (index === 1) return 'asteroid';
    if (index === 2) return 'ship';
    if (Math.random() < 0.45) return 'planet';
    if (Math.random() < 0.50) return 'ship';
    return 'asteroid';
}

function placeAmbientSpaceEntityAtEdge(entity) {
    const margin = entity.marginNorm || AMBIENT_SPACE_STAR_MARGIN;
    const absX = Math.abs(entity.vxPx || 0);
    const absY = Math.abs(entity.vyPx || 0);
    const total = absX + absY;
    if (!total) {
        entity.x = Math.random() * (1 + margin * 2) - margin;
        entity.y = Math.random() * (1 + margin * 2) - margin;
        return;
    }
    if (Math.random() < absX / total) {
        entity.x = entity.vxPx < 0 ? 1 + margin : -margin;
        entity.y = Math.random() * (1 + margin * 2) - margin;
        return;
    }
    entity.x = Math.random() * (1 + margin * 2) - margin;
    entity.y = entity.vyPx < 0 ? 1 + margin : -margin;
}

function setAmbientSpaceStarColor(star) {
    const tone = Math.random();
    if (tone < 0.78) {
        const neutral = 220 + Math.random() * 28;
        star.r = Math.round(Math.min(255, neutral + Math.random() * 6));
        star.g = Math.round(Math.min(255, neutral + Math.random() * 6));
        star.b = Math.round(Math.min(255, neutral + Math.random() * 10));
        return;
    }
    if (tone < 0.93) {
        star.r = 205 + Math.floor(Math.random() * 18);
        star.g = 220 + Math.floor(Math.random() * 22);
        star.b = 240 + Math.floor(Math.random() * 15);
        return;
    }
    star.r = 236 + Math.floor(Math.random() * 20);
    star.g = 218 + Math.floor(Math.random() * 18);
    star.b = 198 + Math.floor(Math.random() * 18);
}

function createAmbientSpaceStar(width, height, spawnAtEdge) {
    const layerRoll = Math.random();
    const layer = layerRoll < 0.70 ? 'far' : (layerRoll < 0.92 ? 'mid' : 'near');
    const angle = AMBIENT_SPACE_DRIFT_ANGLE + (Math.random() - 0.5) * AMBIENT_SPACE_DRIFT_SPREAD;
    const star = {
        kind: 'star',
        layer,
        marginNorm: AMBIENT_SPACE_STAR_MARGIN
    };

    if (layer === 'far') {
        star.vxPx = Math.cos(angle) * (4 + Math.random() * 4);
        star.vyPx = Math.sin(angle) * (4 + Math.random() * 4);
        star.size = 0.5 + Math.random() * 0.35;
        star.baseAlpha = 0.16 + Math.random() * 0.16;
        star.twinkleAmount = Math.random() < 0.05 ? 0.03 + Math.random() * 0.03 : 0;
        star.halo = false;
        star.trailLength = 0;
    } else if (layer === 'mid') {
        star.vxPx = Math.cos(angle) * (5 + Math.random() * 6);
        star.vyPx = Math.sin(angle) * (5 + Math.random() * 6);
        star.size = 0.72 + Math.random() * 0.55;
        star.baseAlpha = 0.28 + Math.random() * 0.22;
        star.twinkleAmount = Math.random() < 0.11 ? 0.04 + Math.random() * 0.05 : 0;
        star.halo = Math.random() < 0.05;
        star.trailLength = star.halo ? 0.8 + Math.random() * 0.8 : 0;
    } else {
        star.vxPx = Math.cos(angle) * (10 + Math.random() * 10);
        star.vyPx = Math.sin(angle) * (10 + Math.random() * 10);
        star.size = 1.2 + Math.random() * 1.0;
        star.baseAlpha = 0.48 + Math.random() * 0.28;
        star.twinkleAmount = Math.random() < 0.18 ? 0.05 + Math.random() * 0.06 : 0;
        star.halo = Math.random() < 0.38;
        star.trailLength = star.halo ? 1.3 + Math.random() * 2.0 : 0;
    }

    star.driftPhase = Math.random() * Math.PI * 2;
    star.driftSpeed = layer === 'far' ? (0.10 + Math.random() * 0.18) : (0.04 + Math.random() * 0.08);
    star.driftAmountPx = layer === 'far' ? (0.6 + Math.random() * 1.1) : (0.15 + Math.random() * 0.35);
    star.twinklePhase = Math.random() * Math.PI * 2;
    star.twinkleSpeed = 0.6 + Math.random() * 1.8;
    star.haloRadius = star.halo ? (layer === 'near' ? 3.2 + Math.random() * 2.8 : 2.0 + Math.random() * 1.6) : 0;
    setAmbientSpaceStarColor(star);

    if (spawnAtEdge) {
        placeAmbientSpaceEntityAtEdge(star);
    } else {
        star.x = Math.random() * (1 + AMBIENT_SPACE_STAR_MARGIN * 2) - AMBIENT_SPACE_STAR_MARGIN;
        star.y = Math.random() * (1 + AMBIENT_SPACE_STAR_MARGIN * 2) - AMBIENT_SPACE_STAR_MARGIN;
    }
    return star;
}

function createAmbientSpaceNebula(width, height, spawnAtEdge) {
    const palette = Math.random() < 0.5
        ? { a: [84, 136, 236], b: [26, 66, 148] }
        : { a: [82, 170, 178], b: [26, 86, 104] };
    const angle = AMBIENT_SPACE_DRIFT_ANGLE + (Math.random() - 0.5) * 0.06;
    const nebula = {
        kind: 'nebula',
        rotation: Math.random() * Math.PI * 2,
        rotationSpeed: (Math.random() < 0.5 ? -1 : 1) * (0.0108 + Math.random() * 0.0216),
        driftScale: 1,
        baseAlpha: 0.040 + Math.random() * 0.024,
        scalePx: 120 + Math.random() * 95,
        marginNorm: 0.26,
        colorA: palette.a,
        colorB: palette.b,
        lobes: []
    };

    nebula.vxPx = Math.cos(angle) * (4 + Math.random() * 4);
    nebula.vyPx = Math.sin(angle) * (4 + Math.random() * 4);

    for (let i = 0; i < 4 + Math.floor(Math.random() * 3); i++) {
        nebula.lobes.push({
            x: (Math.random() - 0.5) * 0.9,
            y: (Math.random() - 0.5) * 0.8,
            scale: 0.42 + Math.random() * 0.64,
            scaleX: 0.62 + Math.random() * 0.92,
            scaleY: 0.26 + Math.random() * 0.62,
            rotation: Math.random() * Math.PI * 2,
            alpha: 0.64 + Math.random() * 0.34
        });
    }

    if (spawnAtEdge) {
        placeAmbientSpaceEntityAtEdge(nebula);
    } else {
        nebula.x = Math.random() * (1 + nebula.marginNorm * 2) - nebula.marginNorm;
        nebula.y = Math.random() * (1 + nebula.marginNorm * 2) - nebula.marginNorm;
    }
    return nebula;
}

function createAmbientSpaceObject(width, height, kind, spawnAtEdge) {
    const angle = AMBIENT_SPACE_DRIFT_ANGLE + (Math.random() - 0.5) * 0.10;
    const object = {
        kind,
        rotation: Math.random() * Math.PI * 2,
        wobblePhase: Math.random() * Math.PI * 2,
        wobbleSpeed: 0.06 + Math.random() * 0.20,
        wobbleAmountPx: 0.4 + Math.random() * 1.2,
        destroyed: false
    };

    if (kind === 'planet') {
        object.vxPx = Math.cos(angle) * (0.06 + Math.random() * 0.09);
        object.vyPx = Math.sin(angle) * (0.06 + Math.random() * 0.09);
        object.depth = 0.12 + Math.random() * 0.12;
        object.scalePx = 12 + Math.random() * 8;
        object.baseAlpha = 0.08 + Math.random() * 0.05;
        object.rotationSpeed = 0.004 + Math.random() * 0.009;
        object.driftScale = 0.95;
        object.hasRing = Math.random() < 0.333;
        object.marginNorm = 0.12;
        object.colorA = [86 + Math.floor(Math.random() * 80), 132 + Math.floor(Math.random() * 70), 196 + Math.floor(Math.random() * 48)];
        object.colorB = [18 + Math.floor(Math.random() * 40), 46 + Math.floor(Math.random() * 42), 98 + Math.floor(Math.random() * 52)];
        object.atmo = [148 + Math.floor(Math.random() * 64), 198 + Math.floor(Math.random() * 48), 255];
    } else if (kind === 'asteroid') {
        object.vxPx = Math.cos(angle) * (0.10 + Math.random() * 0.16);
        object.vyPx = Math.sin(angle) * (0.10 + Math.random() * 0.16);
        object.depth = 0.28 + Math.random() * 0.28;
        object.scalePx = 6.5 + Math.random() * 5.2;
        object.baseAlpha = 0.15 + Math.random() * 0.07;
        object.rotationSpeed = (Math.random() < 0.5 ? -1 : 1) * (0.03 + Math.random() * 0.06);
        object.driftScale = 0.92;
        object.wobbleAmountPx = 0.05 + Math.random() * 0.18;
        object.marginNorm = 0.09;
        object.points = [];
        const pointCount = 7 + Math.floor(Math.random() * 4);
        for (let i = 0; i < pointCount; i++) {
            object.points.push(0.68 + Math.random() * 0.42);
        }
        object.colorA = [136 + Math.floor(Math.random() * 28), 128 + Math.floor(Math.random() * 20), 116 + Math.floor(Math.random() * 16)];
        object.colorB = [68 + Math.floor(Math.random() * 20), 62 + Math.floor(Math.random() * 16), 56 + Math.floor(Math.random() * 14)];
    } else {
        object.vxPx = Math.cos(angle) * (0.12 + Math.random() * 0.18);
        object.vyPx = Math.sin(angle) * (0.12 + Math.random() * 0.18);
        object.depth = 0.34 + Math.random() * 0.22;
        object.scalePx = 8.5 + Math.random() * 5.0;
        object.baseAlpha = 0.14 + Math.random() * 0.06;
        object.rotationSpeed = (Math.random() < 0.5 ? -1 : 1) * (0.02 + Math.random() * 0.05);
        object.driftScale = 0.88;
        object.wobbleAmountPx = 0.03 + Math.random() * 0.12;
        object.marginNorm = 0.10;
        object.shipType = ['destroyer', 'xwing', 'tie', 'falcon'][Math.floor(Math.random() * 4)];
        object.engine = [116 + Math.floor(Math.random() * 70), 186 + Math.floor(Math.random() * 50), 255];
        object.colorA = [170 + Math.floor(Math.random() * 26), 184 + Math.floor(Math.random() * 20), 208 + Math.floor(Math.random() * 18)];
        object.colorB = [76 + Math.floor(Math.random() * 18), 90 + Math.floor(Math.random() * 18), 122 + Math.floor(Math.random() * 18)];
    }

    if (spawnAtEdge) {
        placeAmbientSpaceEntityAtEdge(object);
    } else {
        object.x = Math.random() * (1 + object.marginNorm * 2) - object.marginNorm;
        object.y = Math.random() * (1 + object.marginNorm * 2) - object.marginNorm;
    }
    return object;
}

function drawAmbientSpace(ctx, settings, width, height, dt) {
    if (!screensaverState.stars) initAmbientSpaceState(settings, width, height);
    screensaverState.ambientTime = (screensaverState.ambientTime || 0) + dt;
    const speedScale = screensaverState.ambientSpeed || 1;
    const exitElapsed = screensaverState.exiting
        ? (performance.now() - (screensaverState.exitStartedAt || performance.now())) / 1000
        : 0;

    const bg = ctx.createLinearGradient(0, 0, 0, height);
    bg.addColorStop(0, 'rgba(7,13,24,0.98)');
    bg.addColorStop(0.45, 'rgba(2,6,14,0.98)');
    bg.addColorStop(1, 'rgba(0,1,4,0.98)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const hazeLeft = ctx.createRadialGradient(width * 0.18, height * 0.16, 0, width * 0.18, height * 0.16, Math.max(width, height) * 0.42);
    hazeLeft.addColorStop(0, 'rgba(18,28,48,0.12)');
    hazeLeft.addColorStop(0.28, 'rgba(9,16,32,0.05)');
    hazeLeft.addColorStop(1, 'rgba(4,8,18,0)');
    ctx.fillStyle = hazeLeft;
    ctx.fillRect(0, 0, width, height);

    const hazeRight = ctx.createRadialGradient(width * 0.82, height * 0.72, 0, width * 0.82, height * 0.72, Math.max(width, height) * 0.46);
    hazeRight.addColorStop(0, 'rgba(10,18,34,0.09)');
    hazeRight.addColorStop(0.3, 'rgba(6,10,22,0.04)');
    hazeRight.addColorStop(1, 'rgba(3,6,14,0)');
    ctx.fillStyle = hazeRight;
    ctx.fillRect(0, 0, width, height);

    drawAmbientSpaceNebulas(ctx, width, height, dt, speedScale);
    drawAmbientSpaceStars(ctx, width, height, dt, speedScale);
    drawAmbientSpaceObjects(ctx, width, height, dt, speedScale, exitElapsed);
    drawAmbientSpaceExplosions(ctx, exitElapsed);

    if (screensaverState.exiting && exitElapsed >= (screensaverState.exitDuration || 0)) {
        screensaverState.exitComplete = true;
    }
}

function drawAmbientSpaceStars(ctx, width, height, dt, speedScale) {
    for (let i = 0; i < screensaverState.stars.length; i++) {
        const star = screensaverState.stars[i];
        const driftPx = Math.sin((screensaverState.ambientTime || 0) * star.driftSpeed + star.driftPhase) * star.driftAmountPx;
        const driftX = -star.vyPx;
        const driftY = star.vxPx;
        const driftLen = Math.max(1, Math.hypot(driftX, driftY));
        const speedX = (star.vxPx + (driftX / driftLen) * driftPx) / Math.max(width, 1);
        const speedY = (star.vyPx + (driftY / driftLen) * driftPx) / Math.max(height, 1);

        star.x += speedX * dt * speedScale;
        star.y += speedY * dt * speedScale;

        if (star.x < -AMBIENT_SPACE_STAR_MARGIN || star.x > 1 + AMBIENT_SPACE_STAR_MARGIN || star.y < -AMBIENT_SPACE_STAR_MARGIN || star.y > 1 + AMBIENT_SPACE_STAR_MARGIN) {
            screensaverState.stars[i] = createAmbientSpaceStar(width, height, true);
            continue;
        }

        let twinkle = 1;
        if (star.twinkleAmount > 0) {
            twinkle += Math.sin((screensaverState.ambientTime || 0) * star.twinkleSpeed + star.twinklePhase) * star.twinkleAmount;
        }

        const alpha = Math.max(0.02, Math.min(1, star.baseAlpha * twinkle));
        const px = star.x * width;
        const py = star.y * height;

        if (star.halo && alpha > 0.04) {
            const haloRadius = star.size * star.haloRadius;
            const halo = ctx.createRadialGradient(px, py, 0, px, py, haloRadius);
            halo.addColorStop(0, `rgba(${star.r},${star.g},${star.b},${(alpha * 0.18).toFixed(3)})`);
            halo.addColorStop(0.34, `rgba(${star.r},${star.g},${star.b},${(alpha * 0.06).toFixed(3)})`);
            halo.addColorStop(1, `rgba(${star.r},${star.g},${star.b},0)`);
            ctx.fillStyle = halo;
            ctx.fillRect(px - haloRadius, py - haloRadius, haloRadius * 2, haloRadius * 2);
        }

        if (star.trailLength > 0 && alpha > 0.08) {
            const speedLen = Math.max(1, Math.hypot(star.vxPx, star.vyPx));
            const tx = (-star.vxPx / speedLen) * star.trailLength;
            const ty = (-star.vyPx / speedLen) * star.trailLength;
            ctx.beginPath();
            ctx.lineCap = 'round';
            ctx.lineWidth = Math.max(0.5, star.size * 0.34);
            ctx.strokeStyle = `rgba(${star.r},${star.g},${star.b},${(alpha * 0.24).toFixed(3)})`;
            ctx.moveTo(px + tx, py + ty);
            ctx.lineTo(px, py);
            ctx.stroke();
        }

        ctx.fillStyle = `rgba(${star.r},${star.g},${star.b},${alpha.toFixed(3)})`;
        if (star.size <= 0.9) {
            ctx.fillRect(px - star.size * 0.5, py - star.size * 0.5, star.size, star.size);
        } else {
            ctx.beginPath();
            ctx.arc(px, py, Math.max(star.size * 0.45, 0.45), 0, Math.PI * 2);
            ctx.fill();
        }
    }
}

function drawAmbientSpaceNebulas(ctx, width, height, dt, speedScale) {
    const scale = Math.max(0.82, Math.min(width, height) / 900);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (let i = 0; i < screensaverState.nebulas.length; i++) {
        const nebula = screensaverState.nebulas[i];
        nebula.x += ((nebula.vxPx / Math.max(width, 1)) * nebula.driftScale) * dt * speedScale;
        nebula.y += ((nebula.vyPx / Math.max(height, 1)) * nebula.driftScale) * dt * speedScale;
        nebula.rotation += nebula.rotationSpeed * dt;

        if (nebula.x < -nebula.marginNorm || nebula.x > 1 + nebula.marginNorm || nebula.y < -nebula.marginNorm || nebula.y > 1 + nebula.marginNorm) {
            screensaverState.nebulas[i] = createAmbientSpaceNebula(width, height, true);
            continue;
        }

        const px = nebula.x * width;
        const py = nebula.y * height;
        const radiusBase = nebula.scalePx * scale;
        const cosR = Math.cos(nebula.rotation);
        const sinR = Math.sin(nebula.rotation);

        for (let li = 0; li < nebula.lobes.length; li++) {
            const lobe = nebula.lobes[li];
            const ox = (lobe.x * cosR - lobe.y * sinR) * radiusBase * 0.9;
            const oy = (lobe.x * sinR + lobe.y * cosR) * radiusBase * 0.7;
            const radius = radiusBase * lobe.scale;
            const alpha = nebula.baseAlpha * lobe.alpha;

            ctx.save();
            ctx.translate(px + ox, py + oy);
            ctx.rotate(nebula.rotation * 0.46 + lobe.rotation);
            ctx.scale(lobe.scaleX, lobe.scaleY);
            const grad = ctx.createRadialGradient(0, 0, radius * 0.05, 0, 0, radius);
            grad.addColorStop(0, `rgba(${nebula.colorA[0]},${nebula.colorA[1]},${nebula.colorA[2]},${(alpha * 1.34).toFixed(3)})`);
            grad.addColorStop(0.42, `rgba(${nebula.colorA[0]},${nebula.colorA[1]},${nebula.colorA[2]},${(alpha * 0.68).toFixed(3)})`);
            grad.addColorStop(0.78, `rgba(${nebula.colorB[0]},${nebula.colorB[1]},${nebula.colorB[2]},${(alpha * 0.24).toFixed(3)})`);
            grad.addColorStop(1, `rgba(${nebula.colorB[0]},${nebula.colorB[1]},${nebula.colorB[2]},0)`);
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.ellipse(0, 0, radius * 0.98, radius * 0.98, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
    }
    ctx.restore();
}

function getAmbientSpaceObjectVisibility(object, exitElapsed) {
    if (!screensaverState.exiting || !object._explosion) return 1;
    const local = (exitElapsed - object._explosion.delay) / Math.max(0.001, object._explosion.duration);
    if (local <= 0) return 1;
    if (local >= 1) {
        object.destroyed = true;
        return 0;
    }
    return Math.max(0, 1 - local * 1.35);
}

function drawAmbientSpaceObjects(ctx, width, height, dt, speedScale, exitElapsed) {
    const minDim = Math.min(width, height);
    const scale = Math.max(0.78, minDim / 900);
    const frameFactor = dt * 60;
    const ambientTime = screensaverState.ambientTime || 0;
    const objects = screensaverState.objects.slice().sort((a, b) => (a.depth || 0) - (b.depth || 0));

    for (let i = 0; i < objects.length; i++) {
        const object = objects[i];
        const driftX = (object.vxPx || 0) / Math.max(width, 1);
        const driftY = (object.vyPx || 0) / Math.max(height, 1);
        const normalX = -(object.vyPx || 0);
        const normalY = object.vxPx || 0;
        const normalLen = Math.max(1, Math.hypot(normalX, normalY));
        const wobble = Math.sin(ambientTime * object.wobbleSpeed + object.wobblePhase) * object.wobbleAmountPx;

        if (!screensaverState.exiting) {
            object.x += driftX * (object.driftScale || 1) * frameFactor * speedScale;
            object.y += driftY * (object.driftScale || 1) * frameFactor * speedScale;
            object.rotation += object.rotationSpeed * dt * speedScale;
            if (object.x < -(object.marginNorm || 0.08) || object.x > 1 + (object.marginNorm || 0.08) || object.y < -(object.marginNorm || 0.08) || object.y > 1 + (object.marginNorm || 0.08)) {
                Object.assign(object, createAmbientSpaceObject(width, height, object.kind, true));
            }
        }

        if (screensaverState.exiting && !object._explosion) {
            object._explosion = screensaverState.explosions.find(explosion => explosion.object === object) || null;
        }

        const alpha = object.baseAlpha * getAmbientSpaceObjectVisibility(object, exitElapsed);
        if (alpha <= 0.01 || object.destroyed) continue;

        const px = object.x * width + (normalX / normalLen) * wobble;
        const py = object.y * height + (normalY / normalLen) * wobble;
        object.lastScreenX = px;
        object.lastScreenY = py;
        object.lastRenderRadius = Math.max(10, object.scalePx * scale);

        ctx.save();
        ctx.translate(px, py);
        if (object.kind === 'planet') {
            ctx.rotate(object.rotation);
            drawAmbientSpacePlanet(ctx, object, scale, alpha);
        } else if (object.kind === 'asteroid') {
            ctx.rotate(object.rotation);
            drawAmbientSpaceAsteroid(ctx, object, scale, alpha);
        } else {
            drawAmbientSpaceShip(ctx, object, scale, alpha);
        }
        ctx.restore();
    }
}

function drawAmbientSpacePlanet(ctx, object, scale, alpha) {
    const radius = object.scalePx * scale;

    if (object.hasRing) {
        ctx.save();
        ctx.rotate(object.rotation * 0.5);
        ctx.scale(1.82, 0.54);
        ctx.strokeStyle = `rgba(${object.atmo[0]},${object.atmo[1]},${object.atmo[2]},${(alpha * 0.22).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.0, radius * 0.10);
        ctx.beginPath();
        ctx.arc(0, 0, radius * 1.30, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    }

    const glow = ctx.createRadialGradient(0, 0, radius * 0.22, 0, 0, radius * 1.28);
    glow.addColorStop(0, `rgba(${object.atmo[0]},${object.atmo[1]},${object.atmo[2]},${(alpha * 0.13).toFixed(3)})`);
    glow.addColorStop(0.68, `rgba(${object.atmo[0]},${object.atmo[1]},${object.atmo[2]},${(alpha * 0.06).toFixed(3)})`);
    glow.addColorStop(1, `rgba(${object.atmo[0]},${object.atmo[1]},${object.atmo[2]},0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 1.12, 0, Math.PI * 2);
    ctx.fill();

    const body = ctx.createRadialGradient(radius * AMBIENT_SPACE_LIGHT_X * 0.35, radius * AMBIENT_SPACE_LIGHT_Y * 0.35, radius * 0.08, 0, 0, radius);
    body.addColorStop(0, `rgba(${object.colorA[0]},${object.colorA[1]},${object.colorA[2]},${Math.min(0.98, alpha * 1.18).toFixed(3)})`);
    body.addColorStop(0.46, `rgba(${object.colorA[0]},${object.colorA[1]},${object.colorA[2]},${(alpha * 0.98).toFixed(3)})`);
    body.addColorStop(1, `rgba(${object.colorB[0]},${object.colorB[1]},${object.colorB[2]},${(alpha * 0.86).toFixed(3)})`);
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.clip();
    const highlight = ctx.createRadialGradient(
        radius * AMBIENT_SPACE_LIGHT_X,
        radius * AMBIENT_SPACE_LIGHT_Y,
        radius * 0.04,
        radius * AMBIENT_SPACE_LIGHT_X,
        radius * AMBIENT_SPACE_LIGHT_Y,
        radius * 1.12
    );
    highlight.addColorStop(0, `rgba(255,244,216,${Math.min(0.34, alpha * 0.95).toFixed(3)})`);
    highlight.addColorStop(0.34, `rgba(255,230,186,${Math.min(0.16, alpha * 0.48).toFixed(3)})`);
    highlight.addColorStop(1, 'rgba(255,230,186,0)');
    ctx.fillStyle = highlight;
    ctx.fillRect(-radius * 1.2, -radius * 1.2, radius * 2.4, radius * 2.4);

    const shadow = ctx.createRadialGradient(radius * 0.42, radius * 0.34, radius * 0.06, radius * 0.42, radius * 0.34, radius * 1.18);
    shadow.addColorStop(0, 'rgba(8,12,22,0)');
    shadow.addColorStop(0.55, `rgba(8,12,22,${Math.min(0.14, alpha * 0.42).toFixed(3)})`);
    shadow.addColorStop(1, `rgba(4,6,12,${Math.min(0.28, alpha * 0.82).toFixed(3)})`);
    ctx.fillStyle = shadow;
    ctx.fillRect(-radius * 1.2, -radius * 1.2, radius * 2.4, radius * 2.4);
    ctx.restore();

    ctx.strokeStyle = `rgba(255,255,255,${Math.min(0.16, alpha * 0.30).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.7, radius * 0.05);
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.98, 0, Math.PI * 2);
    ctx.stroke();
}

function drawAmbientSpaceAsteroid(ctx, object, scale, alpha) {
    const radius = object.scalePx * scale;
    ctx.beginPath();
    for (let i = 0; i < object.points.length; i++) {
        const angle = (i / object.points.length) * Math.PI * 2;
        const pointRadius = radius * object.points[i];
        const px = Math.cos(angle) * pointRadius;
        const py = Math.sin(angle) * pointRadius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    }
    ctx.closePath();

    const grad = ctx.createRadialGradient(radius * AMBIENT_SPACE_LIGHT_X * 0.22, radius * AMBIENT_SPACE_LIGHT_Y * 0.22, radius * 0.08, 0, 0, radius * 1.06);
    grad.addColorStop(0, `rgba(${object.colorA[0]},${object.colorA[1]},${object.colorA[2]},${Math.min(0.96, alpha * 1.04).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${object.colorB[0]},${object.colorB[1]},${object.colorB[2]},${(alpha * 0.92).toFixed(3)})`);
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.strokeStyle = `rgba(255,255,255,${Math.min(0.10, alpha * 0.32).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.8, radius * 0.06);
    ctx.stroke();
}

function drawAmbientSpaceShip(ctx, object, scale, alpha) {
    const size = object.scalePx * scale;
    ctx.save();
    ctx.rotate(Math.atan2(object.vyPx || 0, object.vxPx || 0) + Math.PI / 2 + object.rotation * 0.35);
    ctx.fillStyle = `rgba(${object.colorA[0]},${object.colorA[1]},${object.colorA[2]},${alpha.toFixed(3)})`;
    ctx.strokeStyle = `rgba(${object.colorB[0]},${object.colorB[1]},${object.colorB[2]},${(alpha * 0.88).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.8, size * 0.08);

    if (object.shipType === 'destroyer') {
        ctx.beginPath();
        ctx.moveTo(0, -size * 1.10);
        ctx.lineTo(size * 0.50, size * 0.86);
        ctx.lineTo(-size * 0.50, size * 0.86);
        ctx.closePath();
    } else if (object.shipType === 'xwing') {
        ctx.beginPath();
        ctx.moveTo(0, -size);
        ctx.lineTo(size * 0.18, -size * 0.14);
        ctx.lineTo(size * 0.74, size * 0.86);
        ctx.lineTo(size * 0.30, size * 0.22);
        ctx.lineTo(-size * 0.30, size * 0.22);
        ctx.lineTo(-size * 0.74, size * 0.86);
        ctx.lineTo(-size * 0.18, -size * 0.14);
        ctx.closePath();
    } else if (object.shipType === 'tie') {
        ctx.fillRect(-size * 0.14, -size * 0.46, size * 0.28, size * 0.92);
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.22, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.rect(-size * 0.72, -size * 0.62, size * 0.20, size * 1.24);
        ctx.rect(size * 0.52, -size * 0.62, size * 0.20, size * 1.24);
        ctx.fill();
        ctx.strokeRect(-size * 0.72, -size * 0.62, size * 0.20, size * 1.24);
        ctx.strokeRect(size * 0.52, -size * 0.62, size * 0.20, size * 1.24);
        ctx.restore();
        return;
    } else {
        ctx.beginPath();
        ctx.moveTo(0, -size * 0.92);
        ctx.bezierCurveTo(size * 0.86, -size * 0.60, size * 0.86, size * 0.60, 0, size * 0.92);
        ctx.bezierCurveTo(-size * 0.86, size * 0.60, -size * 0.86, -size * 0.60, 0, -size * 0.92);
        ctx.closePath();
    }

    const hull = ctx.createLinearGradient(size * AMBIENT_SPACE_LIGHT_X, size * AMBIENT_SPACE_LIGHT_Y, size * 0.94, size * 0.78);
    hull.addColorStop(0, `rgba(${object.colorA[0]},${object.colorA[1]},${object.colorA[2]},${Math.min(0.96, alpha * 0.96).toFixed(3)})`);
    hull.addColorStop(0.42, `rgba(${object.colorA[0]},${object.colorA[1]},${object.colorA[2]},${(alpha * 0.82).toFixed(3)})`);
    hull.addColorStop(1, `rgba(${object.colorB[0]},${object.colorB[1]},${object.colorB[2]},${(alpha * 0.88).toFixed(3)})`);
    ctx.fillStyle = hull;
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = `rgba(${object.engine[0]},${object.engine[1]},${object.engine[2]},${(alpha * 0.24).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(0, size * 0.84, Math.max(1.4, size * 0.10), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
}

function drawAmbientSpaceExplosions(ctx, exitElapsed) {
    if (!screensaverState.explosions || !screensaverState.explosions.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < screensaverState.explosions.length; i++) {
        const explosion = screensaverState.explosions[i];
        const local = (exitElapsed - explosion.delay) / Math.max(0.001, explosion.duration);
        if (local <= 0 || local >= 1) continue;
        const burst = 1 - Math.pow(1 - local, 3);
        const radius = explosion.radius * (0.8 + burst * 2.8);
        const coreRadius = explosion.radius * (0.22 + burst * 0.74);
        const alpha = Math.max(0, 1 - local);

        const blast = ctx.createRadialGradient(explosion.x, explosion.y, 0, explosion.x, explosion.y, radius);
        blast.addColorStop(0, `rgba(255,252,244,${Math.min(1, alpha * 1.2).toFixed(3)})`);
        blast.addColorStop(0.12, `rgba(255,224,150,${Math.min(0.96, alpha * 0.96).toFixed(3)})`);
        blast.addColorStop(0.34, `rgba(255,150,42,${Math.min(0.84, alpha * 0.74).toFixed(3)})`);
        blast.addColorStop(0.72, `rgba(255,74,10,${Math.min(0.42, alpha * 0.32).toFixed(3)})`);
        blast.addColorStop(1, 'rgba(32,0,0,0)');
        ctx.fillStyle = blast;
        ctx.fillRect(explosion.x - radius, explosion.y - radius, radius * 2, radius * 2);

        const whiteHot = ctx.createRadialGradient(explosion.x, explosion.y, 0, explosion.x, explosion.y, coreRadius);
        whiteHot.addColorStop(0, `rgba(255,255,255,${Math.min(1, alpha).toFixed(3)})`);
        whiteHot.addColorStop(0.42, `rgba(255,242,196,${Math.min(0.94, alpha * 0.84).toFixed(3)})`);
        whiteHot.addColorStop(1, 'rgba(255,200,120,0)');
        ctx.fillStyle = whiteHot;
        ctx.beginPath();
        ctx.arc(explosion.x, explosion.y, coreRadius, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = `rgba(255,224,168,${Math.min(0.56, alpha * 0.46).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.5, explosion.radius * 0.12);
        ctx.beginPath();
        ctx.arc(explosion.x, explosion.y, explosion.radius * (0.5 + burst * 2.1), 0, Math.PI * 2);
        ctx.stroke();
    }
    ctx.restore();
}

window.VellumLazyFeatures.register('screensaver', {
    toggleScreensaverSettingsPanel: toggleScreensaverSettingsPanel,
    startScreensaver: startScreensaver,
    stopScreensaver: stopScreensaver,
    resetIdleTimer: resetIdleTimer,
    loadScreensaverSettings: loadScreensaverSettings
});
