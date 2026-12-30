(function (root) {
    'use strict';

    if (!root || !root.vellumGraphics || typeof root.vellumGraphics.createRenderer !== 'function') return;
    if (typeof root.vellumGraphics.createEffectRenderer === 'function') return;

    var EFFECT_MODULE_VERSION = '1.1.0';
    var EFFECT_SCHEMA = 'vellum-effect-pack.v1';
    var EFFECT_MAX_PASSES = 4;
    var BUILTIN_PRESETS = ['scanlines', 'crt-light', 'crt-heavy', 'crt-rounded', 'shadow-mask', 'monitor-bezel', 'arcade-bezel', 'green-phosphor', 'amber-terminal', 'vhs-lite'];
    var _effectCapabilitiesPromise = null;
    var VERTEX_SHADER_SOURCE = [
        '#version 300 es',
        'precision mediump float;',
        'layout(location = 0) in vec2 aPos;',
        'layout(location = 1) in vec2 aUv;',
        'out vec2 vUv;',
        'void main() {',
        '  vUv = aUv;',
        '  gl_Position = vec4(aPos, 0.0, 1.0);',
        '}'
    ].join('\n');
    var PASSTHROUGH_FRAGMENT_SOURCE = [
        '#version 300 es',
        'precision mediump float;',
        'in vec2 vUv;',
        'uniform sampler2D uInput;',
        'out vec4 outColor;',
        'void main() {',
        '  outColor = texture(uInput, vUv);',
        '}'
    ].join('\n');

    function cloneJson(value) {
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (e) {
            return value;
        }
    }

    function createStatusEmitter(handler, backend) {
        return function (kind, detail) {
            if (typeof handler !== 'function') return;
            try {
                handler({
                    backend: backend || '',
                    kind: String(kind || '').trim() || 'status',
                    detail: detail || null,
                    time: Date.now()
                });
            } catch (e) {
                // ignore status handler errors
            }
        };
    }

    function normalizeColor(input) {
        if (Array.isArray(input)) {
            return {
                rgba: [
                    Number(input[0]) || 0,
                    Number(input[1]) || 0,
                    Number(input[2]) || 0,
                    input.length > 3 ? Math.max(0, Math.min(1, Number(input[3]))) : 1
                ]
            };
        }
        return { rgba: [0, 0, 0, 1] };
    }

    function normalizeScale(scale) {
        if (typeof scale === 'number' && isFinite(scale) && scale > 0) {
            return { x: scale, y: scale };
        }
        if (scale && typeof scale === 'object') {
            var sx = Number(scale.x);
            var sy = Number(scale.y);
            return {
                x: sx > 0 ? sx : 1,
                y: sy > 0 ? sy : 1
            };
        }
        return { x: 1, y: 1 };
    }

    function normalizeNumericUniforms(uniforms) {
        var normalized = {};
        var source = uniforms && typeof uniforms === 'object' ? uniforms : {};
        Object.keys(source).forEach(function (key) {
            var value = source[key];
            if (typeof value === 'number' && isFinite(value)) {
                normalized[key] = value;
                return;
            }
            if (Array.isArray(value)) {
                var numeric = value.map(function (entry) { return Number(entry); }).filter(function (entry) { return isFinite(entry); });
                if (numeric.length >= 1 && numeric.length <= 4) normalized[key] = numeric.slice(0, 4);
            }
        });
        return normalized;
    }

    function normalizeEffectOrder(preferred, fallback) {
        var order = [];
        function add(name) {
            var value = String(name || '').toLowerCase();
            if (!value) return;
            if (value === 'webgl2' && order.indexOf('webgl2') === -1) order.push('webgl2');
            if (value === 'canvas2d' && order.indexOf('canvas2d') === -1) order.push('canvas2d');
            if (value === 'webgpu' && order.indexOf('webgl2') === -1) order.push('webgl2');
        }
        if (Array.isArray(preferred)) preferred.forEach(add);
        else add(preferred);
        if (Array.isArray(fallback)) fallback.forEach(add);
        else add(fallback);
        add('webgl2');
        add('canvas2d');
        return order;
    }

    function isDirectTextureSource(source) {
        if (!source) return false;
        try {
            if (root.HTMLCanvasElement && source instanceof root.HTMLCanvasElement) return true;
        } catch (e) {
            // ignore
        }
        try {
            if (root.HTMLImageElement && source instanceof root.HTMLImageElement) return true;
        } catch (e2) {
            // ignore
        }
        try {
            if (root.HTMLVideoElement && source instanceof root.HTMLVideoElement) return true;
        } catch (e3) {
            // ignore
        }
        try {
            if (root.OffscreenCanvas && source instanceof root.OffscreenCanvas) return true;
        } catch (e4) {
            // ignore
        }
        return false;
    }

    async function normalizeTextureSource(source) {
        if (!source) throw new Error('Texture source is required.');
        if (isDirectTextureSource(source)) {
            return {
                image: source,
                width: Number(source.width) || Number(source.videoWidth) || 1,
                height: Number(source.height) || Number(source.videoHeight) || 1,
                shouldClose: false
            };
        }
        if (typeof root.createImageBitmap === 'function') {
            try {
                if (source instanceof root.ImageBitmap) {
                    return { image: source, width: source.width, height: source.height, shouldClose: false };
                }
            } catch (e) {
                // ignore instanceof issues
            }
            try {
                var bitmap = await root.createImageBitmap(source);
                return { image: bitmap, width: bitmap.width, height: bitmap.height, shouldClose: true };
            } catch (bitmapErr) {
                // ignore and try other forms
            }
        }
        return {
            image: source,
            width: Number(source.width) || Number(source.videoWidth) || 1,
            height: Number(source.height) || Number(source.videoHeight) || 1,
            shouldClose: false
        };
    }

    async function loadText(url) {
        var loader = root.__vellumGraphicsResourceLoader;
        if (loader && typeof loader.loadText === 'function') {
            return loader.loadText(url);
        }
        var response = await root.fetch(url, { credentials: 'same-origin' });
        if (!response.ok) throw new Error('Failed to load shader resource: ' + response.status + ' ' + response.statusText);
        return response.text();
    }

    async function loadJson(url) {
        var loader = root.__vellumGraphicsResourceLoader;
        if (loader && typeof loader.loadJson === 'function') {
            return loader.loadJson(url);
        }
        var response = await root.fetch(url, { credentials: 'same-origin' });
        if (!response.ok) throw new Error('Failed to load effect pack: ' + response.status + ' ' + response.statusText);
        return response.json();
    }

    async function loadImage(url) {
        var loader = root.__vellumGraphicsResourceLoader;
        if (loader && typeof loader.loadImage === 'function') {
            return loader.loadImage(url);
        }
        if (!root.Image) {
            throw new Error('Image loading is unavailable in this context.');
        }
        var response = await root.fetch(url, { credentials: 'same-origin' });
        if (!response.ok) throw new Error('Failed to load effect image: ' + response.status + ' ' + response.statusText);
        var blob = await response.blob();
        var urlApi = root.URL || (root.window && root.window.URL) || null;
        if (!urlApi || typeof urlApi.createObjectURL !== 'function') {
            throw new Error('Blob URL support is unavailable in this context.');
        }
        return new Promise(function (resolve, reject) {
            var image = new Image();
            var objectUrl = urlApi.createObjectURL(blob);
            image.onload = function () {
                try { urlApi.revokeObjectURL(objectUrl); } catch (e) { /* ignore */ }
                resolve(image);
            };
            image.onerror = function () {
                try { urlApi.revokeObjectURL(objectUrl); } catch (e) { /* ignore */ }
                reject(new Error('Failed to decode effect image: ' + url));
            };
            image.src = objectUrl;
        });
    }

    function validateEffectPack(pack) {
        if (!pack || typeof pack !== 'object') throw new Error('Effect pack must be an object.');
        if (String(pack.schema || '').trim() !== EFFECT_SCHEMA) throw new Error('Unsupported effect pack schema.');
        var passes = Array.isArray(pack.passes) ? pack.passes : [];
        if (!passes.length) throw new Error('Effect pack must declare at least one pass.');
        if (passes.length > EFFECT_MAX_PASSES) throw new Error('Effect pack exceeds maximum supported passes (' + EFFECT_MAX_PASSES + ').');
    }

    function buildBuiltinPack(name, options) {
        var opts = options || {};
        var intensity = Math.max(0, Math.min(1.6, Number(opts.intensity) || 1));
        var scanStrength = Math.max(0.15, Math.min(1.6, Number(opts.scanlines) || 1));
        function shader(lines) { return lines.join('\n'); }
        if (name === 'scanlines') {
            return {
                schema: EFFECT_SCHEMA,
                id: 'builtin-scanlines',
                name: 'Scanlines',
                passes: [{
                    id: 'scanlines',
                    input: 'source',
                    uniforms: { uLineStrength: 0.22 * scanStrength },
                    fragmentSource: shader([
                        '#version 300 es',
                        'precision mediump float;',
                        'in vec2 vUv;',
                        'uniform sampler2D uInput;',
                        'uniform vec2 uOutputSize;',
                        'uniform float uLineStrength;',
                        'out vec4 outColor;',
                        'void main() {',
                        '  vec4 color = texture(uInput, vUv);',
                        '  float lines = 1.0 - sin(vUv.y * uOutputSize.y * 3.14159265) * uLineStrength;',
                        '  outColor = vec4(color.rgb * lines, color.a);',
                        '}'
                    ])
                }]
            };
        }
        if (name === 'crt-light') {
            return {
                schema: EFFECT_SCHEMA,
                id: 'builtin-crt-light',
                name: 'CRT Light',
                passes: [{
                    id: 'crt-light',
                    input: 'source',
                    uniforms: {
                        uCurvature: 0.045 * intensity,
                        uVignette: 0.32 * intensity
                    },
                    fragmentSource: shader([
                        '#version 300 es',
                        'precision mediump float;',
                        'in vec2 vUv;',
                        'uniform sampler2D uInput;',
                        'uniform vec2 uOutputSize;',
                        'uniform float uCurvature;',
                        'uniform float uVignette;',
                        'out vec4 outColor;',
                        'void main() {',
                        '  vec2 uv = vUv * 2.0 - 1.0;',
                        '  float dist = dot(uv, uv);',
                        '  vec2 warped = uv * (1.0 + dist * uCurvature);',
                        '  vec2 sampleUv = warped * 0.5 + 0.5;',
                        '  if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }',
                        '  vec4 color = texture(uInput, sampleUv);',
                        '  float scan = 1.0 - sin(sampleUv.y * uOutputSize.y * 3.14159265) * 0.12;',
                        '  float vignette = 1.0 - smoothstep(0.42, 1.18, length(uv)) * uVignette;',
                        '  outColor = vec4(color.rgb * scan * vignette, color.a);',
                        '}'
                    ])
                }]
            };
        }
        if (name === 'crt-heavy') {
            return {
                schema: EFFECT_SCHEMA,
                id: 'builtin-crt-heavy',
                name: 'CRT Heavy',
                passes: [
                    {
                        id: 'glow-pass',
                        input: 'source',
                        uniforms: { uGlow: 0.35 * intensity },
                        fragmentSource: shader([
                            '#version 300 es',
                            'precision mediump float;',
                            'in vec2 vUv;',
                            'uniform sampler2D uInput;',
                            'uniform vec2 uTexelSize;',
                            'uniform float uGlow;',
                            'out vec4 outColor;',
                            'void main() {',
                            '  vec3 base = texture(uInput, vUv).rgb;',
                            '  vec3 blur = vec3(0.0);',
                            '  blur += texture(uInput, vUv + vec2(-uTexelSize.x * 2.0, 0.0)).rgb;',
                            '  blur += texture(uInput, vUv + vec2(uTexelSize.x * 2.0, 0.0)).rgb;',
                            '  blur += texture(uInput, vUv + vec2(0.0, -uTexelSize.y * 2.0)).rgb;',
                            '  blur += texture(uInput, vUv + vec2(0.0, uTexelSize.y * 2.0)).rgb;',
                            '  blur *= 0.25;',
                            '  outColor = vec4(mix(base, blur, uGlow), 1.0);',
                            '}'
                        ])
                    },
                    {
                        id: 'crt-composite',
                        input: 'previous',
                        uniforms: {
                            uMaskStrength: 0.22 * intensity,
                            uCurvature: 0.08 * intensity
                        },
                        fragmentSource: shader([
                            '#version 300 es',
                            'precision mediump float;',
                            'in vec2 vUv;',
                            'uniform sampler2D uInput;',
                            'uniform sampler2D uSource;',
                            'uniform vec2 uOutputSize;',
                            'uniform float uMaskStrength;',
                            'uniform float uCurvature;',
                            'out vec4 outColor;',
                            'void main() {',
                            '  vec2 uv = vUv * 2.0 - 1.0;',
                            '  float dist = dot(uv, uv);',
                            '  vec2 warped = uv * (1.0 + dist * uCurvature);',
                            '  vec2 sampleUv = warped * 0.5 + 0.5;',
                            '  if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }',
                            '  vec3 glow = texture(uInput, sampleUv).rgb;',
                            '  vec3 source = texture(uSource, sampleUv).rgb;',
                            '  float mask = 1.0 - abs(sin(sampleUv.x * uOutputSize.x * 1.5707963)) * uMaskStrength;',
                            '  float scan = 1.0 - abs(sin(sampleUv.y * uOutputSize.y * 3.14159265)) * 0.22;',
                            '  float vignette = 1.0 - smoothstep(0.42, 1.15, length(uv)) * 0.48;',
                            '  vec3 color = mix(source, glow, 0.45) * mask * scan * vignette;',
                            '  outColor = vec4(color, 1.0);',
                            '}'
                        ])
                    }
                ]
            };
        }
        if (name === 'crt-rounded') {
            return {
                schema: EFFECT_SCHEMA,
                id: 'builtin-crt-rounded',
                name: 'CRT Rounded',
                passes: [{
                    id: 'crt-rounded',
                    input: 'source',
                    uniforms: {
                        uCurvature: 0.065 * intensity,
                        uCornerRadius: 0.17,
                        uEdgeSoftness: 0.03,
                        uVignette: 0.44 * intensity
                    },
                    fragmentSource: shader([
                        '#version 300 es',
                        'precision mediump float;',
                        'in vec2 vUv;',
                        'uniform sampler2D uInput;',
                        'uniform vec2 uOutputSize;',
                        'uniform float uCurvature;',
                        'uniform float uCornerRadius;',
                        'uniform float uEdgeSoftness;',
                        'uniform float uVignette;',
                        'out vec4 outColor;',
                        'float roundedRectMask(vec2 p, vec2 halfSize, float radius, float softness) {',
                        '  vec2 d = abs(p) - (halfSize - vec2(radius));',
                        '  float outside = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - radius;',
                        '  return 1.0 - smoothstep(0.0, softness, outside);',
                        '}',
                        'void main() {',
                        '  vec2 uv = vUv * 2.0 - 1.0;',
                        '  float dist = dot(uv, uv);',
                        '  vec2 warped = uv * (1.0 + dist * uCurvature);',
                        '  vec2 sampleUv = warped * 0.5 + 0.5;',
                        '  vec2 warpedNorm = sampleUv * 2.0 - 1.0;',
                        '  float mask = roundedRectMask(warpedNorm, vec2(0.96, 0.92), uCornerRadius, uEdgeSoftness);',
                        '  if (mask <= 0.001 || sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {',
                        '    outColor = vec4(0.0, 0.0, 0.0, 1.0);',
                        '    return;',
                        '  }',
                        '  vec4 color = texture(uInput, sampleUv);',
                        '  float scan = 1.0 - abs(sin(sampleUv.y * uOutputSize.y * 3.14159265)) * 0.20;',
                        '  float grille = 1.0 - abs(sin(sampleUv.x * uOutputSize.x * 1.5707963)) * 0.08;',
                        '  float vignette = 1.0 - smoothstep(0.40, 1.10, length(uv)) * uVignette;',
                        '  vec3 finalColor = color.rgb * scan * grille * vignette;',
                        '  finalColor *= mix(0.78, 1.0, mask);',
                        '  outColor = vec4(finalColor, color.a);',
                        '}'
                    ])
                }]
            };
        }
        if (name === 'shadow-mask') {
            return {
                schema: EFFECT_SCHEMA,
                id: 'builtin-shadow-mask',
                name: 'Shadow Mask',
                passes: [{
                    id: 'shadow-mask',
                    input: 'source',
                    uniforms: {
                        uMaskStrength: 0.28 * intensity,
                        uCurvature: 0.05 * intensity,
                        uBloom: 0.18 * intensity
                    },
                    fragmentSource: shader([
                        '#version 300 es',
                        'precision mediump float;',
                        'in vec2 vUv;',
                        'uniform sampler2D uInput;',
                        'uniform vec2 uOutputSize;',
                        'uniform float uMaskStrength;',
                        'uniform float uCurvature;',
                        'uniform float uBloom;',
                        'out vec4 outColor;',
                        'void main() {',
                        '  vec2 uv = vUv * 2.0 - 1.0;',
                        '  float dist = dot(uv, uv);',
                        '  vec2 warped = uv * (1.0 + dist * uCurvature);',
                        '  vec2 sampleUv = warped * 0.5 + 0.5;',
                        '  if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {',
                        '    outColor = vec4(0.0, 0.0, 0.0, 1.0);',
                        '    return;',
                        '  }',
                        '  vec3 src = texture(uInput, sampleUv).rgb;',
                        '  float triad = floor(mod(sampleUv.x * uOutputSize.x, 3.0));',
                        '  vec3 mask = vec3(1.0 - uMaskStrength * 0.70);',
                        '  if (triad < 0.5) { mask.r = 1.0; }',
                        '  else if (triad < 1.5) { mask.g = 1.0; }',
                        '  else { mask.b = 1.0; }',
                        '  float scan = 1.0 - abs(sin(sampleUv.y * uOutputSize.y * 3.14159265)) * 0.26;',
                        '  float glow = 1.0 + smoothstep(0.2, 1.0, max(src.r, max(src.g, src.b))) * uBloom;',
                        '  float vignette = 1.0 - smoothstep(0.40, 1.12, length(uv)) * 0.40;',
                        '  vec3 color = src * mask * scan * glow * vignette;',
                        '  outColor = vec4(color, 1.0);',
                        '}'
                    ])
                }]
            };
        }
        if (name === 'monitor-bezel') {
            return {
                schema: EFFECT_SCHEMA,
                id: 'builtin-monitor-bezel',
                name: 'Monitor Bezel',
                passes: [{
                    id: 'monitor-bezel',
                    input: 'source',
                    uniforms: {
                        uInsetX: 0.13,
                        uInsetY: 0.16,
                        uCornerRadius: 0.11,
                        uFrameRadius: 0.16,
                        uEdgeSoftness: 0.012,
                        uBezelGlow: 0.28 * intensity
                    },
                    fragmentSource: shader([
                        '#version 300 es',
                        'precision mediump float;',
                        'in vec2 vUv;',
                        'uniform sampler2D uInput;',
                        'uniform vec2 uOutputSize;',
                        'uniform float uInsetX;',
                        'uniform float uInsetY;',
                        'uniform float uCornerRadius;',
                        'uniform float uFrameRadius;',
                        'uniform float uEdgeSoftness;',
                        'uniform float uBezelGlow;',
                        'out vec4 outColor;',
                        'float roundedRectMask(vec2 p, vec2 halfSize, float radius, float softness) {',
                        '  vec2 d = abs(p) - (halfSize - vec2(radius));',
                        '  float outside = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - radius;',
                        '  return 1.0 - smoothstep(0.0, softness, outside);',
                        '}',
                        'void main() {',
                        '  vec2 uv = vUv * 2.0 - 1.0;',
                        '  float frameMask = roundedRectMask(uv, vec2(0.98, 0.95), uFrameRadius, 0.020);',
                        '  vec2 screenHalf = vec2(1.0 - uInsetX * 2.0, 1.0 - uInsetY * 2.0);',
                        '  float screenMask = roundedRectMask(uv, screenHalf, uCornerRadius, uEdgeSoftness);',
                        '  float frameEdge = frameMask - screenMask;',
                        '  vec3 bezelBase = mix(vec3(0.03, 0.032, 0.038), vec3(0.17, 0.18, 0.20), pow(1.0 - abs(uv.y), 1.6));',
                        '  float topHighlight = 0.20 * pow(max(0.0, 1.0 - abs(uv.y + 0.72)), 7.0);',
                        '  float sideHighlight = 0.10 * pow(max(0.0, 1.0 - abs(abs(uv.x) - 0.88)), 10.0);',
                        '  float sweep = 0.15 * pow(max(0.0, 1.0 - abs(uv.x + uv.y * 0.45 - 0.18)), 7.5);',
                        '  vec3 bezelColor = bezelBase + vec3(topHighlight + sideHighlight + sweep);',
                        '  vec3 finalColor = bezelColor;',
                        '  if (screenMask > 0.001) {',
                        '    vec2 local = vec2(',
                        '      (uv.x + screenHalf.x) / max(screenHalf.x * 2.0, 0.0001),',
                        '      (uv.y + screenHalf.y) / max(screenHalf.y * 2.0, 0.0001)',
                        '    );',
                        '    vec2 screenUv = clamp(local, 0.0, 1.0);',
                        '    vec2 crt = screenUv * 2.0 - 1.0;',
                        '    float crtDist = dot(crt, crt);',
                        '    vec2 warped = crt * (1.0 + crtDist * 0.05 * uBezelGlow);',
                        '    vec2 sampleUv = warped * 0.5 + 0.5;',
                        '    vec3 source = texture(uInput, clamp(sampleUv, 0.0, 1.0)).rgb;',
                        '    float scan = 1.0 - abs(sin(screenUv.y * uOutputSize.y * 3.14159265)) * 0.20;',
                        '    float grille = 1.0 - abs(sin(screenUv.x * uOutputSize.x * 1.5707963)) * 0.11;',
                        '    float glass = 1.0 + 0.10 * pow(max(0.0, 1.0 - abs(crt.x - crt.y * 0.22)), 6.5);',
                        '    float innerGlow = (1.0 - smoothstep(0.82, 1.0, max(abs(crt.x), abs(crt.y)))) * uBezelGlow;',
                        '    float screenReflection = 0.08 * pow(max(0.0, 1.0 - abs(crt.y + 0.45)), 8.0);',
                        '    vec3 screenColor = source * scan * grille * glass + vec3(innerGlow * 0.10, innerGlow * 0.12, innerGlow * 0.16) + vec3(screenReflection);',
                        '    finalColor = mix(bezelColor, screenColor, screenMask);',
                        '  }',
                        '  float innerLip = smoothstep(0.0, 0.035, frameEdge) * (1.0 - smoothstep(0.035, 0.085, frameEdge));',
                        '  finalColor += vec3(innerLip * 0.06, innerLip * 0.065, innerLip * 0.075);',
                        '  finalColor *= frameMask;',
                        '  float frameShadow = 1.0 - smoothstep(0.78, 1.24, length(uv)) * 0.50;',
                        '  outColor = vec4(finalColor * frameShadow, 1.0);',
                        '}'
                    ])
                }]
            };
        }
        if (name === 'arcade-bezel') {
            return {
                schema: EFFECT_SCHEMA,
                id: 'builtin-arcade-bezel',
                name: 'Arcade Bezel',
                passes: [{
                    id: 'arcade-bezel',
                    input: 'source',
                    uniforms: {
                        uInsetX: 0.17,
                        uInsetY: 0.15,
                        uCornerRadius: 0.065,
                        uFrameRadius: 0.08,
                        uGlow: 0.22 * intensity
                    },
                    fragmentSource: shader([
                        '#version 300 es',
                        'precision mediump float;',
                        'in vec2 vUv;',
                        'uniform sampler2D uInput;',
                        'uniform vec2 uOutputSize;',
                        'uniform float uInsetX;',
                        'uniform float uInsetY;',
                        'uniform float uCornerRadius;',
                        'uniform float uFrameRadius;',
                        'uniform float uGlow;',
                        'out vec4 outColor;',
                        'float roundedRectMask(vec2 p, vec2 halfSize, float radius, float softness) {',
                        '  vec2 d = abs(p) - (halfSize - vec2(radius));',
                        '  float outside = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - radius;',
                        '  return 1.0 - smoothstep(0.0, softness, outside);',
                        '}',
                        'void main() {',
                        '  vec2 uv = vUv * 2.0 - 1.0;',
                        '  float outer = roundedRectMask(uv, vec2(0.985, 0.955), uFrameRadius, 0.018);',
                        '  vec2 screenHalf = vec2(1.0 - uInsetX * 2.0, 1.0 - uInsetY * 2.0);',
                        '  float screenMask = roundedRectMask(uv, screenHalf, uCornerRadius, 0.010);',
                        '  float frameOnly = outer - screenMask;',
                        '  vec3 frame = mix(vec3(0.05, 0.02, 0.01), vec3(0.27, 0.05, 0.02), pow(1.0 - abs(uv.y), 1.9));',
                        '  frame += vec3(0.18, 0.04, 0.02) * pow(max(0.0, 1.0 - abs(uv.y + 0.70)), 8.0);',
                        '  frame += vec3(0.05, 0.01, 0.00) * pow(max(0.0, 1.0 - abs(uv.x * 0.55 + uv.y * 0.85 - 0.14)), 10.0);',
                        '  vec3 color = frame * max(frameOnly, 0.0);',
                        '  if (screenMask > 0.001) {',
                        '    vec2 local = vec2(',
                        '      (uv.x + screenHalf.x) / max(screenHalf.x * 2.0, 0.0001),',
                        '      (uv.y + screenHalf.y) / max(screenHalf.y * 2.0, 0.0001)',
                        '    );',
                        '    vec2 suv = clamp(local, 0.0, 1.0);',
                        '    vec2 crt = suv * 2.0 - 1.0;',
                        '    float cd = dot(crt, crt);',
                        '    vec2 warped = crt * (1.0 + cd * 0.035);',
                        '    vec2 sampleUv = warped * 0.5 + 0.5;',
                        '    vec3 src = texture(uInput, clamp(sampleUv, 0.0, 1.0)).rgb;',
                        '    float scan = 1.0 - abs(sin(suv.y * uOutputSize.y * 3.14159265)) * 0.18;',
                        '    float mask = 1.0 - abs(sin(suv.x * uOutputSize.x * 1.5707963)) * 0.08;',
                        '    float edgeGlow = (1.0 - smoothstep(0.86, 1.0, max(abs(crt.x), abs(crt.y)))) * uGlow;',
                        '    vec3 screen = src * scan * mask + vec3(edgeGlow * 0.08, edgeGlow * 0.05, edgeGlow * 0.02);',
                        '    color = mix(color, screen, screenMask);',
                        '  }',
                        '  float shadow = 1.0 - smoothstep(0.78, 1.25, length(uv)) * 0.52;',
                        '  outColor = vec4(color * shadow, 1.0);',
                        '}'
                    ])
                }]
            };
        }
        if (name === 'green-phosphor') {
            return {
                schema: EFFECT_SCHEMA,
                id: 'builtin-green-phosphor',
                name: 'Green Phosphor',
                passes: [{
                    id: 'green-phosphor',
                    input: 'source',
                    uniforms: {
                        uGlow: 0.28 * intensity,
                        uNoise: 0.02 * intensity
                    },
                    fragmentSource: shader([
                        '#version 300 es',
                        'precision mediump float;',
                        'in vec2 vUv;',
                        'uniform sampler2D uInput;',
                        'uniform vec2 uOutputSize;',
                        'uniform float uTime;',
                        'uniform float uGlow;',
                        'uniform float uNoise;',
                        'out vec4 outColor;',
                        'float hash(vec2 p) {',
                        '  return fract(sin(dot(p, vec2(127.1, 311.7)) + uTime * 2.3) * 43758.5453123);',
                        '}',
                        'void main() {',
                        '  vec3 src = texture(uInput, vUv).rgb;',
                        '  float luma = dot(src, vec3(0.2126, 0.7152, 0.0722));',
                        '  float scan = 1.0 - abs(sin(vUv.y * uOutputSize.y * 3.14159265)) * 0.18;',
                        '  float grille = 1.0 - abs(sin(vUv.x * uOutputSize.x * 1.5707963)) * 0.05;',
                        '  float noise = (hash(vUv * uOutputSize.xy * 0.35) - 0.5) * uNoise;',
                        '  vec3 phosphor = vec3(0.05, 1.00, 0.38) * luma;',
                        '  phosphor += vec3(0.02, 0.18, 0.06) * smoothstep(0.18, 1.0, luma) * uGlow;',
                        '  float vignette = 1.0 - smoothstep(0.42, 1.15, length(vUv * 2.0 - 1.0)) * 0.34;',
                        '  outColor = vec4((phosphor + noise) * scan * grille * vignette, 1.0);',
                        '}'
                    ])
                }]
            };
        }
        if (name === 'amber-terminal') {
            return {
                schema: EFFECT_SCHEMA,
                id: 'builtin-amber-terminal',
                name: 'Amber Terminal',
                passes: [{
                    id: 'amber-terminal',
                    input: 'source',
                    uniforms: {
                        uGlow: 0.24 * intensity,
                        uNoise: 0.015 * intensity
                    },
                    fragmentSource: shader([
                        '#version 300 es',
                        'precision mediump float;',
                        'in vec2 vUv;',
                        'uniform sampler2D uInput;',
                        'uniform vec2 uOutputSize;',
                        'uniform float uTime;',
                        'uniform float uGlow;',
                        'uniform float uNoise;',
                        'out vec4 outColor;',
                        'float hash(vec2 p) {',
                        '  return fract(sin(dot(p, vec2(91.7, 247.3)) + uTime * 1.9) * 15731.743);',
                        '}',
                        'void main() {',
                        '  vec3 src = texture(uInput, vUv).rgb;',
                        '  float luma = dot(src, vec3(0.2126, 0.7152, 0.0722));',
                        '  float scan = 1.0 - abs(sin(vUv.y * uOutputSize.y * 3.14159265)) * 0.14;',
                        '  float noise = (hash(vUv * uOutputSize.xy * 0.28) - 0.5) * uNoise;',
                        '  vec3 amber = vec3(1.00, 0.58, 0.16) * luma;',
                        '  amber += vec3(0.18, 0.06, 0.01) * smoothstep(0.22, 1.0, luma) * uGlow;',
                        '  float vignette = 1.0 - smoothstep(0.48, 1.15, length(vUv * 2.0 - 1.0)) * 0.26;',
                        '  outColor = vec4((amber + noise) * scan * vignette, 1.0);',
                        '}'
                    ])
                }]
            };
        }
        if (name === 'vhs-lite') {
            return {
                schema: EFFECT_SCHEMA,
                id: 'builtin-vhs-lite',
                name: 'VHS Lite',
                passes: [
                    {
                        id: 'ghost',
                        input: 'source',
                        uniforms: { uGhostOffset: 1.8 * intensity },
                        fragmentSource: shader([
                            '#version 300 es',
                            'precision mediump float;',
                            'in vec2 vUv;',
                            'uniform sampler2D uInput;',
                            'uniform vec2 uTexelSize;',
                            'uniform float uGhostOffset;',
                            'out vec4 outColor;',
                            'void main() {',
                            '  vec2 shift = vec2(uTexelSize.x * uGhostOffset, 0.0);',
                            '  vec3 base = texture(uInput, vUv).rgb;',
                            '  vec3 ghost = texture(uInput, clamp(vUv + shift, 0.0, 1.0)).rgb;',
                            '  outColor = vec4(mix(base, ghost, 0.25), 1.0);',
                            '}'
                        ])
                    },
                    {
                        id: 'vhs-composite',
                        input: 'previous',
                        uniforms: { uNoiseAmount: 0.04 * intensity },
                        fragmentSource: shader([
                            '#version 300 es',
                            'precision mediump float;',
                            'in vec2 vUv;',
                            'uniform sampler2D uInput;',
                            'uniform sampler2D uSource;',
                            'uniform float uTime;',
                            'uniform float uNoiseAmount;',
                            'out vec4 outColor;',
                            'float hash(vec2 p) {',
                            '  return fract(sin(dot(p, vec2(127.1, 311.7)) + uTime * 3.1) * 43758.5453123);',
                            '}',
                            'void main() {',
                            '  vec3 src = texture(uSource, vUv).rgb;',
                            '  vec3 cur = texture(uInput, vUv).rgb;',
                            '  float noise = (hash(vUv * 128.0) - 0.5) * uNoiseAmount;',
                            '  float scan = 1.0 - abs(sin(vUv.y * 900.0 + uTime * 8.0)) * 0.10;',
                            '  vec3 color = mix(src, cur, 0.65);',
                            '  color.r += noise * 1.4;',
                            '  color.g += noise * 0.6;',
                            '  color.b += noise;',
                            '  outColor = vec4(color * scan, 1.0);',
                            '}'
                        ])
                    }
                ]
            };
        }
        throw new Error('Unknown built-in effect preset: ' + name);
    }

    async function resolveEffectPack(packOrUrl, baseUrl) {
        var pack = null;
        var packBaseUrl = baseUrl || root.location.href;
        if (typeof packOrUrl === 'string' && packOrUrl.trim()) {
            var packUrl = new URL(packOrUrl, packBaseUrl).href;
            pack = await loadJson(packUrl);
            packBaseUrl = packUrl;
        } else if (packOrUrl && typeof packOrUrl === 'object') {
            pack = cloneJson(packOrUrl);
            packBaseUrl = pack.__baseUrl || packBaseUrl;
        } else {
            throw new Error('Effect pack reference is required.');
        }
        validateEffectPack(pack);
        var normalizedPack = {
            schema: EFFECT_SCHEMA,
            id: String(pack.id || 'effect-pack').trim(),
            name: String(pack.name || pack.id || 'Effect Pack').trim(),
            baseUrl: packBaseUrl,
            textures: [],
            passes: []
        };
        var textures = Array.isArray(pack.textures) ? pack.textures : [];
        for (var ti = 0; ti < textures.length; ti++) {
            normalizedPack.textures.push({
                name: String(textures[ti].name || '').trim(),
                url: textures[ti].url ? new URL(textures[ti].url, packBaseUrl).href : '',
                image: textures[ti].image || null
            });
        }
        var passes = Array.isArray(pack.passes) ? pack.passes : [];
        for (var pi = 0; pi < passes.length; pi++) {
            var pass = passes[pi];
            var fragmentSource = String(pass.fragmentSource || '');
            if (!fragmentSource) fragmentSource = await loadText(new URL(pass.fragment, packBaseUrl).href);
            normalizedPack.passes.push({
                id: String(pass.id || ('pass-' + (pi + 1))).trim(),
                input: String(pass.input || 'source').trim() || 'source',
                scale: normalizeScale(pass.scale),
                uniforms: normalizeNumericUniforms(pass.uniforms),
                fragmentSource: fragmentSource
            });
        }
        return normalizedPack;
    }

    async function getGraphicsEffectCapabilities(options) {
        var opts = options || {};
        if (_effectCapabilitiesPromise && !opts.forceRefresh) {
            return _effectCapabilitiesPromise.then(cloneJson);
        }
        _effectCapabilitiesPromise = (async function () {
            var baseCaps = await root.vellumGraphics.getGraphicsCapabilities({ forceRefresh: !!opts.forceRefresh });
            var effectBackends = [];
            if (baseCaps.webgl2 && baseCaps.webgl2.supported) effectBackends.push('webgl2');
            if (baseCaps.canvas2d && baseCaps.canvas2d.supported) effectBackends.push('canvas2d');
            return {
                moduleVersion: EFFECT_MODULE_VERSION,
                schema: EFFECT_SCHEMA,
                secureContext: !!baseCaps.secureContext,
                supported: !!effectBackends.length,
                shaderLanguage: 'glsl-es-300',
                maxPasses: EFFECT_MAX_PASSES,
                builtInPresets: BUILTIN_PRESETS.slice(0),
                customPacksSupported: true,
                availableEffectBackends: effectBackends,
                preferredEffectBackend: effectBackends[0] || null,
                reason: effectBackends.length ? '' : 'Effects require WebGL2 or Canvas2D passthrough.',
                effectBackends: {
                    webgl2: {
                        supported: !!(baseCaps.webgl2 && baseCaps.webgl2.supported),
                        reason: baseCaps.webgl2 && baseCaps.webgl2.reason ? baseCaps.webgl2.reason : '',
                        shaderLanguage: 'glsl-es-300'
                    },
                    canvas2d: {
                        supported: !!(baseCaps.canvas2d && baseCaps.canvas2d.supported),
                        passthroughOnly: true,
                        reason: baseCaps.canvas2d && baseCaps.canvas2d.reason ? baseCaps.canvas2d.reason : ''
                    }
                }
            };
        })();
        return _effectCapabilitiesPromise.then(cloneJson);
    }

    function compileShader(gl, type, source) {
        var shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            var log = gl.getShaderInfoLog(shader) || 'Shader compile failed.';
            gl.deleteShader(shader);
            throw new Error(log);
        }
        return shader;
    }

    function createProgram(gl, fragmentSource) {
        var vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
        var fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
        var program = gl.createProgram();
        gl.attachShader(program, vertex);
        gl.attachShader(program, fragment);
        gl.bindAttribLocation(program, 0, 'aPos');
        gl.bindAttribLocation(program, 1, 'aUv');
        gl.linkProgram(program);
        gl.deleteShader(vertex);
        gl.deleteShader(fragment);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            var log = gl.getProgramInfoLog(program) || 'Program link failed.';
            gl.deleteProgram(program);
            throw new Error(log);
        }
        return program;
    }

    function createCanvasEffectRenderer(canvas, options) {
        var base = null;
        var enabled = false;
        var presetName = '';
        var packName = '';
        var lastError = '';
        return root.vellumGraphics.createRenderer({
            canvas: canvas,
            preferred: 'canvas2d',
            fallback: [],
            alphaMode: options && options.alphaMode,
            clearColor: options && options.clearColor,
            onStatus: options && options.onStatus
        }).then(function (renderer) {
            base = renderer;
            return {
                backend: 'canvas2d',
                effectBackend: 'disabled',
                resize: function (width, height, dpr) { return base.resize(width, height, dpr); },
                clear: function (color) { return base.clear(color); },
                renderTexture: function (source) { return base.renderTexture(source); },
                submitFrame: function () { return base.submitFrame(); },
                destroy: function () { return base.destroy(); },
                setPreset: function (name) {
                    presetName = String(name || '');
                    enabled = false;
                    lastError = '';
                    return Promise.resolve(this.getStatus());
                },
                loadEffectPack: function (packOrUrl) {
                    enabled = false;
                    lastError = '';
                    if (typeof packOrUrl === 'string') packName = packOrUrl;
                    else if (packOrUrl && typeof packOrUrl === 'object') packName = String(packOrUrl.name || packOrUrl.id || '');
                    return Promise.resolve(this.getStatus());
                },
                setEnabled: function (value) {
                    enabled = value !== false;
                    return enabled;
                },
                getStatus: function () {
                    return {
                        backend: 'canvas2d',
                        effectBackend: 'disabled',
                        enabled: !!enabled,
                        activePackName: packName || presetName || '',
                        lastError: lastError,
                        reason: 'Effects are unavailable. Canvas2D passthrough is active.',
                        builtInPresets: BUILTIN_PRESETS.slice(0)
                    };
                }
            };
        });
    }

    function createWebGlEffectRenderer(canvas, options) {
        var gl = canvas.getContext('webgl2', {
            alpha: (options && options.alphaMode) !== 'opaque',
            antialias: true,
            preserveDrawingBuffer: false,
            premultipliedAlpha: true
        });
        if (!gl) throw new Error('WebGL2 context unavailable.');
        var emitStatus = createStatusEmitter(options && options.onStatus, 'webgl2');
        var destroyed = false;
        var enabled = true;
        var lastError = '';
        var lastClear = normalizeColor(options && options.clearColor);
        var frameIndex = 0;
        var activePack = null;
        var auxTextures = {};
        var sourceSize = { width: 1, height: 1 };
        var vertices = new Float32Array([
            -1, -1, 0, 1,
             1, -1, 1, 1,
            -1,  1, 0, 0,
            -1,  1, 0, 0,
             1, -1, 1, 1,
             1,  1, 1, 0
        ]);
        var vao = gl.createVertexArray();
        var buffer = gl.createBuffer();
        var sourceTexture = gl.createTexture();
        var passthroughProgram = createProgram(gl, PASSTHROUGH_FRAGMENT_SOURCE);
        var renderTargets = [
            { texture: null, framebuffer: null, width: 0, height: 0 },
            { texture: null, framebuffer: null, width: 0, height: 0 }
        ];

        function setupGeometry() {
            gl.bindVertexArray(vao);
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
            gl.enableVertexAttribArray(0);
            gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
            gl.enableVertexAttribArray(1);
            gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
            gl.bindVertexArray(null);
        }

        setupGeometry();
        gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D, null);

        function destroyRenderTarget(target) {
            try { if (target.texture) gl.deleteTexture(target.texture); } catch (e) { /* ignore */ }
            try { if (target.framebuffer) gl.deleteFramebuffer(target.framebuffer); } catch (e2) { /* ignore */ }
            target.texture = null;
            target.framebuffer = null;
            target.width = 0;
            target.height = 0;
        }

        function ensureRenderTarget(target, width, height) {
            width = Math.max(1, Math.round(width || 1));
            height = Math.max(1, Math.round(height || 1));
            if (target.texture && target.framebuffer && target.width === width && target.height === height) return target;
            destroyRenderTarget(target);
            target.texture = gl.createTexture();
            target.framebuffer = gl.createFramebuffer();
            target.width = width;
            target.height = height;
            gl.bindTexture(gl.TEXTURE_2D, target.texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return target;
        }

        function bindTextureUnit(texture, unit) {
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, texture);
        }

        function uploadImageToTexture(texture, image) {
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        }

        function writeUniform(location, value) {
            if (!location || typeof value === 'undefined' || value === null) return;
            if (typeof value === 'number') {
                gl.uniform1f(location, value);
                return;
            }
            if (!Array.isArray(value)) return;
            if (value.length === 1) gl.uniform1f(location, value[0]);
            else if (value.length === 2) gl.uniform2f(location, value[0], value[1]);
            else if (value.length === 3) gl.uniform3f(location, value[0], value[1], value[2]);
            else if (value.length >= 4) gl.uniform4f(location, value[0], value[1], value[2], value[3]);
        }

        function destroyActivePack() {
            if (!activePack) return;
            activePack.passes.forEach(function (pass) {
                try { if (pass.program) gl.deleteProgram(pass.program); } catch (e) { /* ignore */ }
            });
            activePack = null;
        }

        async function loadAuxTextures(pack) {
            Object.keys(auxTextures).forEach(function (name) {
                try { gl.deleteTexture(auxTextures[name].texture); } catch (e) { /* ignore */ }
            });
            auxTextures = {};
            for (var i = 0; i < pack.textures.length; i++) {
                var entry = pack.textures[i];
                var image = entry.image || null;
                if (!image) image = await loadImage(entry.url);
                var texture = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, texture);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
                auxTextures[entry.name] = {
                    texture: texture,
                    width: Number(image.naturalWidth || image.width) || 1,
                    height: Number(image.naturalHeight || image.height) || 1
                };
            }
        }

        async function activatePack(packOrUrl, baseUrl) {
            var pack = await resolveEffectPack(packOrUrl, baseUrl || root.location.href);
            await loadAuxTextures(pack);
            var compiled = {
                id: pack.id,
                name: pack.name,
                passes: [],
                baseUrl: pack.baseUrl
            };
            for (var i = 0; i < pack.passes.length; i++) {
                var pass = pack.passes[i];
                var program = createProgram(gl, pass.fragmentSource);
                var compiledPass = {
                    id: pass.id,
                    input: pass.input,
                    scale: pass.scale,
                    uniforms: pass.uniforms,
                    program: program,
                    locations: {
                        uInput: gl.getUniformLocation(program, 'uInput'),
                        uSource: gl.getUniformLocation(program, 'uSource'),
                        uResolution: gl.getUniformLocation(program, 'uResolution'),
                        uOutputSize: gl.getUniformLocation(program, 'uOutputSize'),
                        uTexelSize: gl.getUniformLocation(program, 'uTexelSize'),
                        uTime: gl.getUniformLocation(program, 'uTime'),
                        uFrame: gl.getUniformLocation(program, 'uFrame')
                    }
                };
                Object.keys(pass.uniforms || {}).forEach(function (name) {
                    compiledPass.locations[name] = gl.getUniformLocation(program, name);
                });
                Object.keys(auxTextures).forEach(function (name) {
                    compiledPass.locations['uTex_' + name] = gl.getUniformLocation(program, 'uTex_' + name);
                });
                compiled.passes.push(compiledPass);
            }
            destroyActivePack();
            activePack = compiled;
            lastError = '';
            emitStatus('effect-pack-loaded', { id: compiled.id, name: compiled.name, passes: compiled.passes.length });
            return getStatus();
        }

        function computeOutputSize(scale) {
            var factor = normalizeScale(scale);
            return {
                width: Math.max(1, Math.round((canvas.width || 1) * factor.x)),
                height: Math.max(1, Math.round((canvas.height || 1) * factor.y))
            };
        }

        function drawPass(pass, inputTexture, inputSize, outputTarget, outputSize) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, outputTarget ? outputTarget.framebuffer : null);
            gl.viewport(0, 0, outputSize.width, outputSize.height);
            gl.clearColor(lastClear.rgba[0], lastClear.rgba[1], lastClear.rgba[2], lastClear.rgba[3]);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.useProgram(pass.program);
            gl.bindVertexArray(vao);
            bindTextureUnit(inputTexture.texture, 0);
            if (pass.locations.uInput) gl.uniform1i(pass.locations.uInput, 0);
            bindTextureUnit(sourceTexture, 1);
            if (pass.locations.uSource) gl.uniform1i(pass.locations.uSource, 1);
            var nextUnit = 2;
            Object.keys(auxTextures).forEach(function (name) {
                bindTextureUnit(auxTextures[name].texture, nextUnit);
                if (pass.locations['uTex_' + name]) gl.uniform1i(pass.locations['uTex_' + name], nextUnit);
                nextUnit += 1;
            });
            if (pass.locations.uResolution) gl.uniform2f(pass.locations.uResolution, inputSize.width, inputSize.height);
            if (pass.locations.uOutputSize) gl.uniform2f(pass.locations.uOutputSize, outputSize.width, outputSize.height);
            if (pass.locations.uTexelSize) gl.uniform2f(pass.locations.uTexelSize, 1 / Math.max(1, inputSize.width), 1 / Math.max(1, inputSize.height));
            if (pass.locations.uTime) gl.uniform1f(pass.locations.uTime, performance.now() * 0.001);
            if (pass.locations.uFrame) gl.uniform1f(pass.locations.uFrame, frameIndex);
            Object.keys(pass.uniforms || {}).forEach(function (name) {
                writeUniform(pass.locations[name], pass.uniforms[name]);
            });
            gl.drawArrays(gl.TRIANGLES, 0, 6);
            gl.bindVertexArray(null);
        }

        function drawPassthrough(texture) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.clearColor(lastClear.rgba[0], lastClear.rgba[1], lastClear.rgba[2], lastClear.rgba[3]);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.useProgram(passthroughProgram);
            gl.bindVertexArray(vao);
            bindTextureUnit(texture, 0);
            var inputLoc = gl.getUniformLocation(passthroughProgram, 'uInput');
            if (inputLoc) gl.uniform1i(inputLoc, 0);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
            gl.bindVertexArray(null);
        }

        function getStatus() {
            return {
                backend: 'webgl2',
                effectBackend: activePack && enabled ? 'webgl2' : 'disabled',
                enabled: !!enabled,
                activePackId: activePack ? activePack.id : '',
                activePackName: activePack ? activePack.name : '',
                lastError: lastError || '',
                builtInPresets: BUILTIN_PRESETS.slice(0)
            };
        }

        function handleContextLost(event) {
            event.preventDefault();
            emitStatus('context-lost', { message: 'WebGL2 context lost.' });
        }

        function handleContextRestored() {
            emitStatus('context-restored', { message: 'WebGL2 context restored.' });
        }

        canvas.addEventListener('webglcontextlost', handleContextLost);
        canvas.addEventListener('webglcontextrestored', handleContextRestored);
        emitStatus('ready', { backend: 'webgl2', effectBackend: 'webgl2' });

        return {
            backend: 'webgl2',
            effectBackend: 'webgl2',
            resize: function (width, height, dpr) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                var size = {
                    cssWidth: Math.max(1, Math.round(Number(width) || canvas.clientWidth || canvas.width || 1)),
                    cssHeight: Math.max(1, Math.round(Number(height) || canvas.clientHeight || canvas.height || 1))
                };
                var pixelRatio = typeof root.vellumGraphics.resolveDevicePixelRatio === 'function'
                    ? root.vellumGraphics.resolveDevicePixelRatio(dpr)
                    : Math.max(1, Number(dpr) || Number(root.devicePixelRatio) || 1);
                canvas.width = Math.max(1, Math.round(size.cssWidth * pixelRatio));
                canvas.height = Math.max(1, Math.round(size.cssHeight * pixelRatio));
                if (!canvas.style.width) canvas.style.width = size.cssWidth + 'px';
                if (!canvas.style.height) canvas.style.height = size.cssHeight + 'px';
                emitStatus('resize', {
                    cssWidth: size.cssWidth,
                    cssHeight: size.cssHeight,
                    pixelWidth: canvas.width,
                    pixelHeight: canvas.height,
                    dpr: pixelRatio
                });
                return {
                    cssWidth: size.cssWidth,
                    cssHeight: size.cssHeight,
                    pixelWidth: canvas.width,
                    pixelHeight: canvas.height,
                    dpr: pixelRatio
                };
            },
            clear: function (color) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                lastClear = normalizeColor(color || lastClear);
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.viewport(0, 0, canvas.width, canvas.height);
                gl.clearColor(lastClear.rgba[0], lastClear.rgba[1], lastClear.rgba[2], lastClear.rgba[3]);
                gl.clear(gl.COLOR_BUFFER_BIT);
                return true;
            },
            renderTexture: async function (source) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                var normalized = await normalizeTextureSource(source);
                sourceSize = { width: Math.max(1, normalized.width), height: Math.max(1, normalized.height) };
                uploadImageToTexture(sourceTexture, normalized.image);
                if (normalized.shouldClose && normalized.image && typeof normalized.image.close === 'function') {
                    try { normalized.image.close(); } catch (closeErr) { /* ignore */ }
                }
                if (!enabled || !activePack || !activePack.passes.length) {
                    drawPassthrough(sourceTexture);
                    frameIndex += 1;
                    return true;
                }
                var current = { texture: sourceTexture, width: sourceSize.width, height: sourceSize.height };
                var targetIndex = 0;
                for (var i = 0; i < activePack.passes.length; i++) {
                    var pass = activePack.passes[i];
                    var outputSize = computeOutputSize(pass.scale);
                    var isLast = i === activePack.passes.length - 1;
                    var inputRef = current;
                    if (pass.input === 'source') {
                        inputRef = { texture: sourceTexture, width: sourceSize.width, height: sourceSize.height };
                    } else if (pass.input !== 'previous' && auxTextures[pass.input]) {
                        inputRef = { texture: auxTextures[pass.input].texture, width: auxTextures[pass.input].width, height: auxTextures[pass.input].height };
                    }
                    var target = null;
                    if (!isLast) target = ensureRenderTarget(renderTargets[targetIndex], outputSize.width, outputSize.height);
                    drawPass(pass, inputRef, inputRef, target, isLast ? { width: canvas.width, height: canvas.height } : outputSize);
                    if (!isLast) {
                        current = { texture: target.texture, width: target.width, height: target.height };
                        targetIndex = targetIndex === 0 ? 1 : 0;
                    }
                }
                frameIndex += 1;
                return true;
            },
            submitFrame: function () {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                gl.flush();
                return true;
            },
            destroy: function () {
                destroyed = true;
                canvas.removeEventListener('webglcontextlost', handleContextLost);
                canvas.removeEventListener('webglcontextrestored', handleContextRestored);
                destroyActivePack();
                destroyRenderTarget(renderTargets[0]);
                destroyRenderTarget(renderTargets[1]);
                Object.keys(auxTextures).forEach(function (name) {
                    try { gl.deleteTexture(auxTextures[name].texture); } catch (e) { /* ignore */ }
                });
                auxTextures = {};
                try { gl.deleteTexture(sourceTexture); } catch (e2) { /* ignore */ }
                try { gl.deleteBuffer(buffer); } catch (e3) { /* ignore */ }
                try { gl.deleteVertexArray(vao); } catch (e4) { /* ignore */ }
                try { gl.deleteProgram(passthroughProgram); } catch (e5) { /* ignore */ }
                emitStatus('destroyed', null);
            },
            setPreset: async function (name, presetOptions) {
                if (!name || String(name).toLowerCase() === 'none') {
                    destroyActivePack();
                    enabled = false;
                    lastError = '';
                    emitStatus('effect-disabled', { reason: 'Preset cleared.' });
                    return getStatus();
                }
                enabled = true;
                try {
                    return await activatePack(buildBuiltinPack(String(name).toLowerCase(), presetOptions || {}), root.location.href);
                } catch (error) {
                    lastError = error && error.message ? error.message : 'Failed to load built-in preset.';
                    emitStatus('effect-pack-error', { message: lastError });
                    throw error;
                }
            },
            loadEffectPack: async function (packOrUrl, baseUrl) {
                enabled = true;
                try {
                    return await activatePack(packOrUrl, baseUrl || root.location.href);
                } catch (error) {
                    lastError = error && error.message ? error.message : 'Failed to load effect pack.';
                    emitStatus('effect-pack-error', { message: lastError });
                    throw error;
                }
            },
            setEnabled: function (value) {
                enabled = value !== false;
                emitStatus(enabled ? 'effect-enabled' : 'effect-disabled', { enabled: enabled });
                return enabled;
            },
            getStatus: getStatus
        };
    }

    async function createEffectRenderer(options) {
        var opts = options || {};
        if (!opts.canvas) throw new Error('createEffectRenderer requires a canvas.');
        var effectCaps = await getGraphicsEffectCapabilities({ forceRefresh: !!opts.forceRefresh });
        var order = normalizeEffectOrder(opts.preferred, opts.fallback);
        var failures = [];
        for (var i = 0; i < order.length; i++) {
            var backend = order[i];
            try {
                var renderer = null;
                if (backend === 'webgl2' && effectCaps.effectBackends.webgl2.supported) {
                    renderer = createWebGlEffectRenderer(opts.canvas, opts);
                } else if (backend === 'canvas2d' && effectCaps.effectBackends.canvas2d.supported) {
                    renderer = await createCanvasEffectRenderer(opts.canvas, opts);
                }
                if (!renderer) continue;
                renderer.resize(opts.width, opts.height, opts.dpr);
                if (opts.effectPack) {
                    await renderer.loadEffectPack(opts.effectPack, opts.baseUrl || root.location.href);
                } else if (opts.preset && String(opts.preset).toLowerCase() !== 'none') {
                    await renderer.setPreset(opts.preset, opts.presetOptions || {});
                } else if (typeof opts.enabled === 'boolean') {
                    renderer.setEnabled(opts.enabled);
                }
                return renderer;
            } catch (error) {
                failures.push({ backend: backend, error: error && error.message ? error.message : 'Effect renderer creation failed.' });
                createStatusEmitter(opts.onStatus, backend)('backend-failed', failures[failures.length - 1]);
            }
        }
        var finalError = new Error('No graphics effect backend could be initialized.');
        finalError.failures = failures;
        throw finalError;
    }

    root.vellumGraphics.effectVersion = EFFECT_MODULE_VERSION;
    root.vellumGraphics.effectSchema = EFFECT_SCHEMA;
    root.vellumGraphics.builtInEffects = BUILTIN_PRESETS.slice(0);
    root.vellumGraphics.getGraphicsEffectCapabilities = getGraphicsEffectCapabilities;
    root.vellumGraphics.createEffectRenderer = createEffectRenderer;
    root.getGraphicsEffectCapabilities = function (options) { return getGraphicsEffectCapabilities(options); };
    root.createEffectRenderer = function (options) { return createEffectRenderer(options); };
})(window);
