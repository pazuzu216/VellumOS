const TRANSFORMERS_JS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
const ORT_WEBGPU_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0/dist/ort.webgpu.min.mjs';
const ORT_DIST_BASE_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0/dist/';
const DEPTH_MODEL_LARGE_ID = 'onnx-community/depth-anything-v2-large-ONNX';
const DEPTH_MODEL_PRIMARY_ID = 'onnx-community/depth-anything-v2-base-ONNX';
const DEPTH_MODEL_FALLBACK_ID = 'onnx-community/depth-anything-v2-small-ONNX';
const SAM_FEATURE_MODEL_ID = 'Xenova/slimsam-77-uniform';
const SAM2_MODEL_ID = 'SharpAI/sam2-hiera-tiny-onnx';
const SAM2_MODEL_BASE_URL = 'https://huggingface.co/SharpAI/sam2-hiera-tiny-onnx/resolve/main';
const SAM2_ENCODER_URL = SAM2_MODEL_BASE_URL + '/encoder.with_runtime_opt.ort';
const SAM2_DECODER_URL = SAM2_MODEL_BASE_URL + '/decoder.onnx';
const SAM2_INPUT_SIZE = 1024;
const SAM2_MASK_SIZE = 256;
const DINO_FEATURE_MODEL_ID = 'Xenova/dinov2-small';
const AI_HEIGHT_SENSITIVITY_MAX = 5;
const FEATURE_DETECTOR_PRIMARY_ID = 'onnx-community/grounding-dino-tiny-ONNX';
const FEATURE_DETECTOR_FALLBACK_ID = 'Xenova/owlv2-base-patch16';
const ELEVATED_FEATURE_LABELS = [
    'building.',
    'house.',
    'hut.',
    'cabin.',
    'roof.',
    'rooftop.',
    'building footprint.',
    'wall.',
    'stone wall.',
    'city wall.',
    'gatehouse.',
    'bridge.',
    'raised platform.',
    'platform.',
    'dock.',
    'pier.',
    'walkway.',
    'tower.',
    'cliff.',
    'cliff edge.',
    'large rock.',
    'boulder.',
    'rock outcrop.',
    'stairs.',
    'balcony.',
    'ledge.',
    'terrace.',
    'ruins.'
];
const GROUND_FEATURE_LABELS = [
    'road.',
    'street.',
    'path.',
    'floor.',
    'water.'
];
const SEMANTIC_TERRAIN_CLASS_DEFS = [
    { id: 'roof', label: 'Roofs', category: 'positive', ratio: 0.58, labels: ['roof.', 'rooftop.', 'building roof.'] },
    { id: 'building', label: 'Buildings', category: 'positive', ratio: 0.54, labels: ['building.', 'house.', 'hut.', 'cabin.', 'building footprint.'] },
    { id: 'ship-deck', label: 'Ship decks', category: 'positive', ratio: 0.48, labels: ['ship deck.', 'boat deck.', 'deck.'] },
    { id: 'bridge', label: 'Bridges', category: 'positive', ratio: 0.46, labels: ['bridge.', 'walkway.', 'raised walkway.'] },
    { id: 'platform', label: 'Platforms', category: 'positive', ratio: 0.46, labels: ['platform.', 'raised platform.', 'dock.', 'pier.', 'terrace.', 'balcony.'] },
    { id: 'stairs', label: 'Stairs', category: 'positive', ratio: 0.34, labels: ['stairs.', 'stairway.', 'steps.'] },
    { id: 'wall-top', label: 'Wall tops', category: 'positive', ratio: 0.42, labels: ['wall top.', 'wall.', 'stone wall.', 'city wall.'] },
    { id: 'cliff-ledge', label: 'Cliff ledges', category: 'positive', ratio: 0.5, labels: ['cliff ledge.', 'ledge.', 'cliff.', 'rock outcrop.', 'large rock.', 'boulder.'] },
    { id: 'trench', label: 'Trenches', category: 'negative', ratio: -0.44, labels: ['trench.', 'ditch.', 'ravine.'] },
    { id: 'crater', label: 'Craters', category: 'negative', ratio: -0.38, labels: ['crater.', 'pit.', 'hole.'] },
    { id: 'water', label: 'Water', category: 'ignore', ratio: 0, labels: ['water.', 'sea.', 'ocean.'] },
    { id: 'ground', label: 'Ground', category: 'ignore', ratio: 0, labels: ['road.', 'street.', 'path.', 'floor.', 'dirt ground.', 'ground.', 'shadow.'] },
    { id: 'boundary', label: 'Boundaries', category: 'boundary', ratio: 0, labels: ['wall edge.', 'cliff edge.', 'railing.', 'ridge.'] },
    { id: 'unclassified-terrain', label: 'Unclassified terrain', category: 'positive', ratio: 0.44, labels: ['terrain surface.', 'raised terrain.', 'battlemap surface.'] }
];

let transformersModulePromise = null;
let ortModulePromise = null;
let depthEstimatorPromise = null;
let depthEstimatorKey = '';
let samSegmenterPromise = null;
let sam2SegmenterPromise = null;
let featureDetectorPromise = null;
let featureDetectorKey = '';
let dinoFeatureExtractorPromise = null;

function nowMs() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

function clamp(value, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number)) return min;
    if (number < min) return min;
    if (number > max) return max;
    return number;
}

function toNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : Number(fallback || 0);
}

function postProgress(requestId, status) {
    self.postMessage({
        type: 'height-model-progress',
        requestId,
        status
    });
}

function sanitizeQualityMode(value) {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'faithful') return 'faithful';
    if (normalized === 'ultra') return 'ultra';
    return normalized === 'large' ? 'large' : 'balanced';
}

function isFaithfulDepthMode(value) {
    return sanitizeQualityMode(value) === 'faithful';
}

function isLargeDepthQualityMode(value) {
    const mode = sanitizeQualityMode(value);
    return mode === 'large' || mode === 'ultra' || mode === 'faithful';
}

function getQualityName(value) {
    const mode = sanitizeQualityMode(value);
    if (mode === 'faithful') return 'Faithful Depth';
    return mode === 'ultra' ? 'Ultra' : mode === 'large' ? 'Large' : 'Balanced';
}

function shouldUseRawDepthInput(message, qualityMode) {
    return isFaithfulDepthMode(qualityMode) || !!(message && (message.faithfulDepth || message.disableShadowNeutralization));
}

function sanitizeEdgePrecision(value) {
    return String(value || '').trim().toLowerCase() === 'sam2' ? 'sam2' : 'standard';
}

function normalizeAssistMode(value) {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'point' || normalized === 'box' || normalized === 'refine-selected') return normalized;
    return '';
}

function normalizeAnalysisMode(value) {
    return String(value || '').trim().toLowerCase() === 'level-assist' ? 'level-assist' : '';
}

function sanitizeAiHeightSensitivity(value) {
    return clamp(toNumber(value, 1.8), 1, AI_HEIGHT_SENSITIVITY_MAX);
}

function sanitizeNormalizedRegion(region) {
    if (!region) return { minX: 0, minY: 0, maxX: 1, maxY: 1 };
    let minX = clamp(Math.min(toNumber(region.minX, 0), toNumber(region.maxX, 1)), 0, 1);
    let minY = clamp(Math.min(toNumber(region.minY, 0), toNumber(region.maxY, 1)), 0, 1);
    let maxX = clamp(Math.max(toNumber(region.minX, 0), toNumber(region.maxX, 1)), 0, 1);
    let maxY = clamp(Math.max(toNumber(region.minY, 0), toNumber(region.maxY, 1)), 0, 1);
    if (maxX - minX < 0.0001) {
        minX = clamp(minX - 0.00005, 0, 1);
        maxX = clamp(maxX + 0.00005, 0, 1);
    }
    if (maxY - minY < 0.0001) {
        minY = clamp(minY - 0.00005, 0, 1);
        maxY = clamp(maxY + 0.00005, 0, 1);
    }
    return { minX, minY, maxX, maxY };
}

function mapFullPointToRegion(point, region) {
    const bounds = sanitizeNormalizedRegion(region);
    const width = Math.max(0.000001, bounds.maxX - bounds.minX);
    const height = Math.max(0.000001, bounds.maxY - bounds.minY);
    return {
        x: roundNorm((clamp(toNumber(point && point.x, bounds.minX), 0, 1) - bounds.minX) / width),
        y: roundNorm((clamp(toNumber(point && point.y, bounds.minY), 0, 1) - bounds.minY) / height),
        label: Math.round(toNumber(point && point.label, 1)) ? 1 : 0
    };
}

function mapRegionPointToFull(point, region) {
    const bounds = sanitizeNormalizedRegion(region);
    return {
        x: roundNorm(bounds.minX + clamp(toNumber(point && point.x, 0), 0, 1) * (bounds.maxX - bounds.minX)),
        y: roundNorm(bounds.minY + clamp(toNumber(point && point.y, 0), 0, 1) * (bounds.maxY - bounds.minY))
    };
}

function mapFullBoundsToRegion(bounds, region) {
    const a = mapFullPointToRegion({ x: bounds && bounds.minX, y: bounds && bounds.minY }, region);
    const b = mapFullPointToRegion({ x: bounds && bounds.maxX, y: bounds && bounds.maxY }, region);
    return sanitizeNormalizedRegion({
        minX: Math.min(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxX: Math.max(a.x, b.x),
        maxY: Math.max(a.y, b.y)
    });
}

function mapAreaFromRegionToFull(area, region) {
    if (!area || !Array.isArray(area.points)) return null;
    return Object.assign({}, area, {
        points: area.points.map((point) => mapRegionPointToFull(point, region)),
        centroid: area.centroid ? mapRegionPointToFull(area.centroid, region) : area.centroid
    });
}

function mapPerspectivePointToRegion(point, region) {
    const mapped = mapFullPointToRegion(point, region);
    return { x: mapped.x, y: mapped.y };
}

function normalizePerspectiveCalibration(raw, sourceRegion) {
    if (!raw || typeof raw !== 'object') return null;
    const region = sanitizeNormalizedRegion(sourceRegion || raw.sourceRegion);
    let groundAxis = null;
    if (raw.groundAxis && raw.groundAxis.near && raw.groundAxis.far) {
        groundAxis = {
            near: mapPerspectivePointToRegion(raw.groundAxis.near, region),
            far: mapPerspectivePointToRegion(raw.groundAxis.far, region)
        };
    }
    let heightReference = null;
    if (raw.heightReference && raw.heightReference.base && raw.heightReference.top) {
        heightReference = {
            base: mapPerspectivePointToRegion(raw.heightReference.base, region),
            top: mapPerspectivePointToRegion(raw.heightReference.top, region),
            heightM: Math.max(0.5, toNumber(raw.heightReference.heightM, 12))
        };
    }
    const groundSamples = (Array.isArray(raw.groundSamples) ? raw.groundSamples : []).map((sample) => {
        const bounds = sample && sample.bounds ? sample.bounds : sample;
        return bounds ? { bounds: mapFullBoundsToRegion(bounds, region) } : null;
    }).filter(Boolean).slice(0, 12);
    if (!groundAxis && !heightReference && !groundSamples.length) return null;
    return {
        sourceRegion: region,
        groundAxis,
        heightReference,
        groundSamples
    };
}

function sampleFieldAtNormalized(field, width, height, point) {
    if (!field || !field.length || !point || !width || !height) return 0;
    const x = clamp(Math.round(clamp(toNumber(point.x, 0.5), 0, 1) * (width - 1)), 0, width - 1);
    const y = clamp(Math.round(clamp(toNumber(point.y, 0.5), 0, 1) * (height - 1)), 0, height - 1);
    const index = y * width + x;
    return index < field.length ? clamp(field[index], 0, 1) : 0;
}

function getPerspectiveAxisInfo(calibration) {
    const axis = calibration && calibration.groundAxis || null;
    const near = axis && axis.near || { x: 0.5, y: 1 };
    const far = axis && axis.far || { x: 0.5, y: 0 };
    const dx = toNumber(far.x, 0.5) - toNumber(near.x, 0.5);
    const dy = toNumber(far.y, 0) - toNumber(near.y, 1);
    const lenSq = Math.max(0.000001, dx * dx + dy * dy);
    return { near, far, dx, dy, lenSq };
}

function perspectiveAxisT(axisInfo, x, y) {
    return ((x - axisInfo.near.x) * axisInfo.dx + (y - axisInfo.near.y) * axisInfo.dy) / axisInfo.lenSq;
}

function collectPerspectiveBaselineSamples(depthScores, width, height, features, calibration, depthSign, axisInfo, sampleMask) {
    const samples = [];
    const total = width * height;
    const step = Math.max(1, Math.round(Math.sqrt(total / 6000)));
    function addSample(x, y, weight) {
        const xi = clamp(Math.round(x), 0, width - 1);
        const yi = clamp(Math.round(y), 0, height - 1);
        const index = yi * width + xi;
        const px = (xi + 0.5) / width;
        const py = (yi + 0.5) / height;
        samples.push({
            t: perspectiveAxisT(axisInfo, px, py),
            value: depthSign * clamp(depthScores[index], 0, 1),
            weight: Math.max(0.1, toNumber(weight, 1))
        });
        if (sampleMask) sampleMask[index] = 1;
    }
    for (let y = 0; y < height; y += step) {
        for (let x = 0; x < width; x += step) {
            const index = y * width + x;
            const road = features && features.road && index < features.road.length ? clamp(features.road[index], 0, 1) : 0;
            const roof = features && features.roof && index < features.roof.length ? clamp(features.roof[index], 0, 1) : 0;
            const structure = features && features.structure && index < features.structure.length ? clamp(features.structure[index], 0, 1) : 0;
            if (road > 0.58 && Math.max(roof, structure) < 0.5) addSample(x, y, road);
        }
    }
    if (calibration && calibration.groundAxis) {
        for (let index = 0; index <= 24; index += 1) {
            const ratio = index / 24;
            addSample(
                (calibration.groundAxis.near.x + (calibration.groundAxis.far.x - calibration.groundAxis.near.x) * ratio) * (width - 1),
                (calibration.groundAxis.near.y + (calibration.groundAxis.far.y - calibration.groundAxis.near.y) * ratio) * (height - 1),
                2.4
            );
        }
    }
    (calibration && Array.isArray(calibration.groundSamples) ? calibration.groundSamples : []).forEach((sample) => {
        const bounds = sanitizeNormalizedRegion(sample && sample.bounds);
        const minX = clamp(Math.floor(bounds.minX * width), 0, width - 1);
        const minY = clamp(Math.floor(bounds.minY * height), 0, height - 1);
        const maxX = clamp(Math.ceil(bounds.maxX * width), minX + 1, width);
        const maxY = clamp(Math.ceil(bounds.maxY * height), minY + 1, height);
        const sampleStep = Math.max(1, Math.round(Math.sqrt(((maxX - minX) * (maxY - minY)) / 72)));
        for (let y = minY; y < maxY; y += sampleStep) {
            for (let x = minX; x < maxX; x += sampleStep) {
                addSample(x, y, 3.2);
            }
        }
    });
    return samples;
}

function fitPerspectiveBaseline(samples) {
    if (!Array.isArray(samples) || samples.length < 6) return null;
    let sw = 0;
    let st = 0;
    let sv = 0;
    let stt = 0;
    let stv = 0;
    samples.forEach((sample) => {
        const weight = Math.max(0.001, toNumber(sample.weight, 1));
        const t = toNumber(sample.t, 0);
        const value = toNumber(sample.value, 0);
        sw += weight;
        st += t * weight;
        sv += value * weight;
        stt += t * t * weight;
        stv += t * value * weight;
    });
    const denominator = sw * stt - st * st;
    if (Math.abs(denominator) < 0.000001 || sw <= 0) return { a: sv / Math.max(0.000001, sw), b: 0 };
    const b = (sw * stv - st * sv) / denominator;
    const a = (sv - b * st) / sw;
    return { a, b };
}

function buildPerspectiveField(depthScores, width, height, features, rawCalibration, options) {
    const calibration = normalizePerspectiveCalibration(rawCalibration, options && options.sourceRegion || rawCalibration && rawCalibration.sourceRegion);
    const total = width * height;
    if (!calibration || !depthScores || !depthScores.length || !width || !height) return null;
    let depthSign = 1;
    if (calibration.heightReference) {
        const baseDepth = sampleFieldAtNormalized(depthScores, width, height, calibration.heightReference.base);
        const topDepth = sampleFieldAtNormalized(depthScores, width, height, calibration.heightReference.top);
        depthSign = topDepth >= baseDepth ? 1 : -1;
    }
    const axisInfo = getPerspectiveAxisInfo(calibration);
    const sampleMask = new Float32Array(total);
    const samples = collectPerspectiveBaselineSamples(depthScores, width, height, features, calibration, depthSign, axisInfo, sampleMask);
    const baseline = fitPerspectiveBaseline(samples);
    const signedDepth = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        signedDepth[index] = depthSign * clamp(depthScores[index], 0, 1);
    }
    const broad = boxBlurFloat(signedDepth, width, height, Math.max(5, Math.round(Math.min(width, height) / 24)));
    const residual = new Float32Array(total);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const index = y * width + x;
            const px = (x + 0.5) / width;
            const py = (y + 0.5) / height;
            const t = perspectiveAxisT(axisInfo, px, py);
            const expected = baseline ? baseline.a + baseline.b * t : broad[index];
            residual[index] = Math.max(0, signedDepth[index] - expected);
        }
    }
    normalizeScores(residual);
    const field = new Float32Array(total);
    const groundMask = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        const roof = features && features.roof && index < features.roof.length ? clamp(features.roof[index], 0, 1) : 0;
        const structure = features && features.structure && index < features.structure.length ? clamp(features.structure[index], 0, 1) : 0;
        const road = features && features.road && index < features.road.length ? clamp(features.road[index], 0, 1) : 0;
        const shadow = features && features.shadow && index < features.shadow.length ? clamp(features.shadow[index], 0, 1) : 0;
        field[index] = clamp(residual[index] * 0.7 + roof * 0.16 + structure * 0.12 - road * 0.18 - shadow * 0.08, 0, 1);
        groundMask[index] = clamp(Math.max(sampleMask[index], road * 0.82) * (1 - residual[index] * 0.7), 0, 1);
    }
    normalizeScores(field);
    const smoothedField = boxBlurFloat(field, width, height, 1);
    return {
        field: smoothedField,
        groundMask: boxBlurFloat(groundMask, width, height, 1),
        calibration,
        depthSign,
        baseline,
        sampleCount: samples.length,
        refHeightM: calibration.heightReference ? calibration.heightReference.heightM : 0,
        strength: Math.min(1, (calibration.heightReference ? 0.42 : 0) + (calibration.groundAxis ? 0.34 : 0) + Math.min(0.24, (calibration.groundSamples || []).length * 0.08))
    };
}

function attachPerspectiveFields(imageFeatures, perspectiveInfo) {
    if (!imageFeatures || !perspectiveInfo || !perspectiveInfo.field) return;
    imageFeatures.perspectiveField = perspectiveInfo.field;
    imageFeatures.perspectiveGround = perspectiveInfo.groundMask;
}

async function loadTransformersModule() {
    if (!transformersModulePromise) {
        transformersModulePromise = import(TRANSFORMERS_JS_URL).then((module) => {
            const env = module && module.env;
            if (env) {
                env.allowLocalModels = false;
                env.allowRemoteModels = true;
            }
            return module;
        });
    }
    return transformersModulePromise;
}

async function loadOrtModule() {
    if (!ortModulePromise) {
        ortModulePromise = import(ORT_WEBGPU_URL).then((module) => {
            const ort = module && module.InferenceSession ? module : module && module.default && module.default.InferenceSession ? module.default : module;
            if (!ort || !ort.InferenceSession || !ort.Tensor) {
                throw new Error('ORT_WEBGPU_API_UNAVAILABLE');
            }
            if (ort.env && ort.env.wasm) {
                ort.env.wasm.wasmPaths = ORT_DIST_BASE_URL;
            }
            return ort;
        }).catch((error) => {
            ortModulePromise = null;
            throw error;
        });
    }
    return ortModulePromise;
}

async function loadDepthEstimator(requestId, qualityMode, fallbackLevel) {
    const mode = sanitizeQualityMode(qualityMode);
    const level = String(fallbackLevel || '').trim().toLowerCase();
    const cacheKey = level ? mode + ':' + level : mode;
    if (depthEstimatorPromise && depthEstimatorKey === cacheKey) return depthEstimatorPromise;
    depthEstimatorKey = cacheKey;
    depthEstimatorPromise = (async () => {
        postProgress(requestId, 'Loading Depth Anything V2 model');
        const module = await loadTransformersModule();
        const pipeline = module.pipeline;
        const hasWebGpu = typeof navigator !== 'undefined' && !!navigator.gpu;
        const fallbackAttempts = hasWebGpu
            ? [
                { modelId: DEPTH_MODEL_FALLBACK_ID, options: { device: 'webgpu', dtype: 'fp16' }, backend: 'browser-webgpu-depth-anything-v2-small' },
                { modelId: DEPTH_MODEL_FALLBACK_ID, options: { device: 'webgpu' }, backend: 'browser-webgpu-depth-anything-v2-small' },
                { modelId: DEPTH_MODEL_FALLBACK_ID, options: { device: 'wasm', dtype: 'q8' }, backend: 'browser-wasm-depth-anything-v2-small' }
            ]
            : [
                { modelId: DEPTH_MODEL_FALLBACK_ID, options: { device: 'wasm', dtype: 'q8' }, backend: 'browser-wasm-depth-anything-v2-small' },
                { modelId: DEPTH_MODEL_FALLBACK_ID, options: {}, backend: 'browser-wasm-depth-anything-v2-small' }
            ];
        const baseAttempts = hasWebGpu
            ? [
                { modelId: DEPTH_MODEL_PRIMARY_ID, options: { device: 'webgpu', dtype: 'fp16' }, backend: 'browser-webgpu-depth-anything-v2-base' },
                { modelId: DEPTH_MODEL_PRIMARY_ID, options: { device: 'webgpu' }, backend: 'browser-webgpu-depth-anything-v2-base' }
            ]
            : [];
        const largeAttempts = hasWebGpu
            ? [
                { modelId: DEPTH_MODEL_LARGE_ID, options: { device: 'webgpu', dtype: 'fp16' }, backend: 'browser-webgpu-depth-anything-v2-large' },
                { modelId: DEPTH_MODEL_LARGE_ID, options: { device: 'webgpu' }, backend: 'browser-webgpu-depth-anything-v2-large' }
            ]
            : [];
        const attempts = level === 'small'
            ? fallbackAttempts
            : level === 'base'
                ? baseAttempts.concat(fallbackAttempts)
                : isLargeDepthQualityMode(mode)
                    ? largeAttempts.concat(baseAttempts, fallbackAttempts)
                    : baseAttempts.concat(fallbackAttempts);
        let lastError = null;
        const attemptedModels = [];
        for (const attempt of attempts) {
            const attemptInfo = {
                modelId: attempt.modelId,
                backend: attempt.backend,
                device: String(attempt.options && attempt.options.device || ''),
                dtype: String(attempt.options && attempt.options.dtype || '')
            };
            try {
                postProgress(requestId, attempt.modelId === DEPTH_MODEL_LARGE_ID
                    ? 'Loading Depth Anything V2 Large in browser'
                    : attempt.modelId === DEPTH_MODEL_PRIMARY_ID
                        ? 'Loading Depth Anything V2 Base in browser'
                        : 'Loading Depth Anything V2 Small fallback in browser');
                const estimator = await pipeline('depth-estimation', attempt.modelId, attempt.options);
                return {
                    estimator,
                    backend: attempt.backend,
                    modelId: attempt.modelId,
                    attemptedModels: attemptedModels.concat([Object.assign({}, attemptInfo, { status: 'loaded' })])
                };
            } catch (error) {
                lastError = error;
                attemptedModels.push(Object.assign({}, attemptInfo, {
                    status: 'failed',
                    error: String(error && error.message || error || 'DEPTH_MODEL_LOAD_FAILED')
                }));
            }
        }
        throw lastError || new Error('DEPTH_MODEL_LOAD_FAILED');
    })();
    return depthEstimatorPromise;
}

async function loadSam2Segmenter(requestId) {
    if (sam2SegmenterPromise) return sam2SegmenterPromise;
    sam2SegmenterPromise = (async () => {
        if (typeof navigator === 'undefined' || !navigator.gpu) {
            throw new Error('SAM2_WEBGPU_UNAVAILABLE');
        }
        postProgress(requestId, 'Loading SAM2 Precision edge model in browser');
        const ort = await loadOrtModule();
        const encoderOptions = {
            executionProviders: ['webgpu'],
            graphOptimizationLevel: 'disabled'
        };
        const decoderOptions = {
            executionProviders: ['webgpu']
        };
        const encoder = await ort.InferenceSession.create(SAM2_ENCODER_URL, encoderOptions);
        const decoder = await ort.InferenceSession.create(SAM2_DECODER_URL, decoderOptions);
        return {
            ort,
            encoder,
            decoder,
            backend: 'sam2-webgpu',
            modelId: SAM2_MODEL_ID
        };
    })().catch((error) => {
        sam2SegmenterPromise = null;
        throw error;
    });
    return sam2SegmenterPromise;
}

async function loadSamSegmenter(requestId) {
    if (samSegmenterPromise) return samSegmenterPromise;
    samSegmenterPromise = (async () => {
        if (typeof navigator === 'undefined' || !navigator.gpu) {
            throw new Error('SAM_WEBGPU_UNAVAILABLE');
        }
        postProgress(requestId, 'Loading SlimSAM feature segmenter in browser');
        const module = await loadTransformersModule();
        const SamModel = module.SamModel;
        const AutoProcessor = module.AutoProcessor;
        const RawImage = module.RawImage;
        const Tensor = module.Tensor;
        if (!SamModel || !AutoProcessor || !RawImage || !Tensor) {
            throw new Error('SAM_TRANSFORMERS_API_UNAVAILABLE');
        }
        const attempts = [
            { options: { device: 'webgpu', dtype: 'fp16' }, backend: 'browser-webgpu-sam-slimsam' },
            { options: { device: 'webgpu' }, backend: 'browser-webgpu-sam-slimsam' }
        ];
        let lastError = null;
        for (let index = 0; index < attempts.length; index += 1) {
            const attempt = attempts[index];
            try {
                const model = await SamModel.from_pretrained(SAM_FEATURE_MODEL_ID, attempt.options);
                const processor = await AutoProcessor.from_pretrained(SAM_FEATURE_MODEL_ID);
                return {
                    model,
                    processor,
                    RawImage,
                    Tensor,
                    backend: attempt.backend,
                    modelId: SAM_FEATURE_MODEL_ID
                };
            } catch (error) {
                lastError = error;
            }
        }
        throw lastError || new Error('SAM_MODEL_LOAD_FAILED');
    })().catch((error) => {
        samSegmenterPromise = null;
        throw error;
    });
    return samSegmenterPromise;
}

async function loadFeatureDetector(requestId) {
    const cacheKey = 'default';
    if (featureDetectorPromise && featureDetectorKey === cacheKey) return featureDetectorPromise;
    featureDetectorKey = cacheKey;
    featureDetectorPromise = (async () => {
        postProgress(requestId, 'Loading browser feature detector');
        const module = await loadTransformersModule();
        const pipeline = module.pipeline;
        const hasWebGpu = typeof navigator !== 'undefined' && !!navigator.gpu;
        const attempts = [];
        if (hasWebGpu) {
            attempts.push(
                { modelId: FEATURE_DETECTOR_PRIMARY_ID, options: { device: 'webgpu', dtype: 'fp16' }, backend: 'browser-webgpu-grounding-dino-tiny' },
                { modelId: FEATURE_DETECTOR_PRIMARY_ID, options: { device: 'webgpu' }, backend: 'browser-webgpu-grounding-dino-tiny' }
            );
        }
        attempts.push({ modelId: FEATURE_DETECTOR_PRIMARY_ID, options: { device: 'wasm', dtype: 'q8' }, backend: 'browser-wasm-grounding-dino-tiny' });
        if (hasWebGpu) {
            attempts.push(
                { modelId: FEATURE_DETECTOR_FALLBACK_ID, options: { device: 'webgpu', dtype: 'fp16' }, backend: 'browser-webgpu-owlv2-base' },
                { modelId: FEATURE_DETECTOR_FALLBACK_ID, options: { device: 'webgpu' }, backend: 'browser-webgpu-owlv2-base' }
            );
        }
        attempts.push(
            { modelId: FEATURE_DETECTOR_FALLBACK_ID, options: { device: 'wasm', dtype: 'q8' }, backend: 'browser-wasm-owlv2-base' },
            { modelId: FEATURE_DETECTOR_FALLBACK_ID, options: {}, backend: 'browser-wasm-owlv2-base' }
        );
        let lastError = null;
        for (let index = 0; index < attempts.length; index += 1) {
            const attempt = attempts[index];
            try {
                postProgress(requestId, attempt.modelId === FEATURE_DETECTOR_PRIMARY_ID
                    ? 'Loading Grounding DINO feature detector'
                    : 'Loading OWLv2 feature detector fallback');
                const detector = await pipeline('zero-shot-object-detection', attempt.modelId, attempt.options);
                return { detector, backend: attempt.backend, modelId: attempt.modelId };
            } catch (error) {
                lastError = error;
            }
        }
        throw lastError || new Error('FEATURE_DETECTOR_LOAD_FAILED');
    })().catch((error) => {
        featureDetectorPromise = null;
        featureDetectorKey = '';
        throw error;
    });
    return featureDetectorPromise;
}

async function loadDinoFeatureExtractor(requestId) {
    if (dinoFeatureExtractorPromise) return dinoFeatureExtractorPromise;
    dinoFeatureExtractorPromise = (async () => {
        postProgress(requestId, 'Loading DINOv2 visual feature model');
        const module = await loadTransformersModule();
        const pipeline = module.pipeline;
        if (!pipeline) throw new Error('DINO_TRANSFORMERS_PIPELINE_UNAVAILABLE');
        const hasWebGpu = typeof navigator !== 'undefined' && !!navigator.gpu;
        const attempts = [];
        if (hasWebGpu) {
            attempts.push(
                { options: { device: 'webgpu', dtype: 'fp16' }, backend: 'browser-webgpu-dinov2-small' },
                { options: { device: 'webgpu' }, backend: 'browser-webgpu-dinov2-small' }
            );
        }
        attempts.push(
            { options: { device: 'wasm', dtype: 'q8' }, backend: 'browser-wasm-dinov2-small' },
            { options: {}, backend: 'browser-wasm-dinov2-small' }
        );
        let lastError = null;
        for (let index = 0; index < attempts.length; index += 1) {
            const attempt = attempts[index];
            try {
                const extractor = await pipeline('image-feature-extraction', DINO_FEATURE_MODEL_ID, attempt.options);
                return {
                    extractor,
                    backend: attempt.backend,
                    modelId: DINO_FEATURE_MODEL_ID
                };
            } catch (error) {
                lastError = error;
            }
        }
        throw lastError || new Error('DINO_FEATURE_MODEL_LOAD_FAILED');
    })().catch((error) => {
        dinoFeatureExtractorPromise = null;
        throw error;
    });
    return dinoFeatureExtractorPromise;
}

async function readInputPixels(message) {
    if (message.imageData && message.imageData.data) {
        return {
            width: Math.max(1, Math.round(toNumber(message.width || message.imageData.width, 1))),
            height: Math.max(1, Math.round(toNumber(message.height || message.imageData.height, 1))),
            data: message.imageData.data
        };
    }
    const bitmap = message.imageBitmap;
    const width = Math.max(1, Math.round(toNumber(message.width || bitmap && bitmap.width, 1)));
    const height = Math.max(1, Math.round(toNumber(message.height || bitmap && bitmap.height, 1)));
    if (!bitmap || typeof OffscreenCanvas === 'undefined') {
        throw new Error('IMAGE_BITMAP_UNAVAILABLE');
    }
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
    if (!context) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
    context.drawImage(bitmap, 0, 0, width, height);
    if (typeof bitmap.close === 'function') {
        try {
            bitmap.close();
        } catch (error) {
        }
    }
    return {
        width,
        height,
        data: context.getImageData(0, 0, width, height).data
    };
}

async function pixelsToObjectUrl(pixels) {
    if (typeof OffscreenCanvas === 'undefined' || typeof ImageData === 'undefined') {
        throw new Error('OFFSCREEN_CANVAS_UNAVAILABLE');
    }
    const canvas = new OffscreenCanvas(pixels.width, pixels.height);
    const context = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
    if (!context) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
    const data = pixels.data instanceof Uint8ClampedArray ? pixels.data : new Uint8ClampedArray(pixels.data);
    context.putImageData(new ImageData(data, pixels.width, pixels.height), 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return URL.createObjectURL(blob);
}

async function pixelsRegionToObjectUrl(pixels, left, top, width, height) {
    if (typeof OffscreenCanvas === 'undefined' || typeof ImageData === 'undefined') {
        throw new Error('OFFSCREEN_CANVAS_UNAVAILABLE');
    }
    const sourceWidth = Math.max(1, Math.round(toNumber(pixels && pixels.width, 1)));
    const sourceHeight = Math.max(1, Math.round(toNumber(pixels && pixels.height, 1)));
    const regionLeft = clamp(Math.round(toNumber(left, 0)), 0, sourceWidth - 1);
    const regionTop = clamp(Math.round(toNumber(top, 0)), 0, sourceHeight - 1);
    const regionWidth = clamp(Math.round(toNumber(width, sourceWidth)), 1, sourceWidth - regionLeft);
    const regionHeight = clamp(Math.round(toNumber(height, sourceHeight)), 1, sourceHeight - regionTop);
    const sourceData = pixels && pixels.data;
    if (!sourceData || !sourceData.length) throw new Error('PIXEL_DATA_UNAVAILABLE');
    const targetData = new Uint8ClampedArray(regionWidth * regionHeight * 4);
    for (let y = 0; y < regionHeight; y += 1) {
        const sourceOffset = ((regionTop + y) * sourceWidth + regionLeft) * 4;
        const targetOffset = y * regionWidth * 4;
        for (let index = 0; index < regionWidth * 4; index += 1) {
            targetData[targetOffset + index] = sourceData[sourceOffset + index];
        }
    }
    const canvas = new OffscreenCanvas(regionWidth, regionHeight);
    const context = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
    if (!context) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
    context.putImageData(new ImageData(targetData, regionWidth, regionHeight), 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return URL.createObjectURL(blob);
}

function normalizeScores(scores) {
    let min = Infinity;
    let max = -Infinity;
    for (let index = 0; index < scores.length; index += 1) {
        const value = scores[index];
        if (value < min) min = value;
        if (value > max) max = value;
    }
    const span = max - min;
    if (!Number.isFinite(span) || span < 0.00001) return false;
    for (let index = 0; index < scores.length; index += 1) {
        scores[index] = clamp((scores[index] - min) / span, 0, 1);
    }
    return true;
}

function extractDepthScores(result) {
    const depth = result && (result.predicted_depth || result.depth);
    if (!depth) throw new Error('DEPTH_OUTPUT_MISSING');
    const dims = Array.isArray(depth.dims) ? depth.dims : [];
    const width = Math.max(1, Math.round(toNumber(depth.width || dims[dims.length - 1], 1)));
    const height = Math.max(1, Math.round(toNumber(depth.height || dims[dims.length - 2], 1)));
    const rawData = depth.data || depth.cpuData || depth.ort_tensor && depth.ort_tensor.data;
    if (!rawData || !rawData.length) throw new Error('DEPTH_DATA_MISSING');
    const total = width * height;
    const channels = Math.max(1, Math.round(rawData.length / total));
    const scores = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        const offset = index * channels;
        let value = Number(rawData[offset]) || 0;
        if (channels >= 3) {
            value = ((Number(rawData[offset]) || 0) + (Number(rawData[offset + 1]) || 0) + (Number(rawData[offset + 2]) || 0)) / 3;
        }
        scores[index] = value;
    }
    normalizeScores(scores);
    return { scores, width, height };
}

function buildRawDepthPreview(extracted, maxDimension) {
    if (!extracted || !extracted.scores || !extracted.width || !extracted.height) return null;
    const sourceWidth = Math.max(1, Math.round(toNumber(extracted.width, 1)));
    const sourceHeight = Math.max(1, Math.round(toNumber(extracted.height, 1)));
    const previewMax = clamp(Math.round(toNumber(maxDimension, 512)), 96, 768);
    const scale = Math.min(1, previewMax / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
        const sourceY = Math.min(sourceHeight - 1, Math.max(0, Math.floor(((y + 0.5) * sourceHeight) / height)));
        for (let x = 0; x < width; x += 1) {
            const sourceX = Math.min(sourceWidth - 1, Math.max(0, Math.floor(((x + 0.5) * sourceWidth) / width)));
            const value = clamp(extracted.scores[sourceY * sourceWidth + sourceX], 0, 1);
            const gray = Math.round(value * 255);
            const offset = (y * width + x) * 4;
            data[offset] = gray;
            data[offset + 1] = gray;
            data[offset + 2] = gray;
            data[offset + 3] = 255;
        }
    }
    return {
        width,
        height,
        sourceWidth,
        sourceHeight,
        format: 'rgba8-normalized-depth',
        data
    };
}

function buildRawDepthMap(extracted) {
    if (!extracted || !extracted.scores || !extracted.width || !extracted.height) return null;
    const width = Math.max(1, Math.round(toNumber(extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted.height, 1)));
    const total = width * height;
    const data = new Uint8ClampedArray(total);
    for (let index = 0; index < total; index += 1) {
        data[index] = Math.round(clamp(toNumber(extracted.scores[index], 0), 0, 1) * 255);
    }
    return {
        width,
        height,
        format: 'u8-normalized-depth',
        data
    };
}

function extractDepthScoresFromRawDepthMap(rawDepthMap) {
    const width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
    const height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
    const total = width * height;
    const source = rawDepthMap && rawDepthMap.data;
    if (!source || source.length < total) throw new Error('RAW_DEPTH_MAP_MISSING');
    const scores = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        scores[index] = clamp(toNumber(source[index], 0) / 255, 0, 1);
    }
    return { scores, width, height };
}

function sanitizeDepthTransferRange(low, high) {
    let depthLow = clamp(toNumber(low, 0.35), 0, 1);
    let depthHigh = clamp(toNumber(high, 1), 0, 1);
    if (depthHigh < depthLow) {
        const swap = depthLow;
        depthLow = depthHigh;
        depthHigh = swap;
    }
    if (depthHigh - depthLow < 0.01) {
        depthHigh = clamp(depthLow + 0.01, 0, 1);
        depthLow = clamp(Math.min(depthLow, depthHigh - 0.01), 0, 1);
    }
    return { depthLow, depthHigh };
}

function sanitizeDepthTransferLevels(value) {
    return clamp(Math.round(toNumber(value, 5)), 2, 24);
}

function sanitizeDepthTransferMergeTolerance(value) {
    return clamp(toNumber(value, 0.06), 0.01, 0.24);
}

function sanitizeDepthTransferMinAreaScale(value) {
    return clamp(toNumber(value, 1), 0.1, 3);
}

function buildDepthTransferFields(extracted) {
    const width = Math.max(1, Math.round(toNumber(extracted && extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted && extracted.height, 1)));
    const total = width * height;
    const raw = new Float32Array(total);
    const source = extracted && extracted.scores;
    for (let index = 0; index < total; index += 1) {
        raw[index] = clamp(toNumber(source && source[index], 0), 0, 1);
    }
    const blur = boxBlurFloat(raw, width, height, 1);
    const smooth = new Float32Array(total);
    const gradient = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        smooth[index] = raw[index] * 0.82 + blur[index] * 0.18;
    }
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const index = y * width + x;
            const left = raw[y * width + Math.max(0, x - 1)];
            const right = raw[y * width + Math.min(width - 1, x + 1)];
            const up = raw[Math.max(0, y - 1) * width + x];
            const down = raw[Math.min(height - 1, y + 1) * width + x];
            const dx = Math.abs(right - left);
            const dy = Math.abs(down - up);
            gradient[index] = Math.sqrt(dx * dx + dy * dy);
        }
    }
    return { raw, smooth, gradient, width, height };
}

function getDepthTransferColor(levelIndex, levelCount) {
    const palette = [
        [67, 155, 222],
        [51, 184, 155],
        [136, 189, 75],
        [226, 181, 63],
        [232, 123, 58],
        [210, 83, 118],
        [151, 97, 213],
        [82, 118, 226],
        [46, 171, 207],
        [103, 186, 107],
        [235, 160, 54],
        [218, 88, 86]
    ];
    const normalized = levelCount > 1 ? levelIndex / (levelCount - 1) : 0;
    const index = clamp(Math.round(normalized * (palette.length - 1)), 0, palette.length - 1);
    return palette[index];
}

function getDepthTransferBoundaryRatio(pixels, labels, width, height, label) {
    if (!Array.isArray(pixels) || !pixels.length) return 1;
    let boundary = 0;
    pixels.forEach((pixel) => {
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        if (x <= 0 || x >= width - 1 || y <= 0 || y >= height - 1 ||
            labels[pixel - 1] !== label ||
            labels[pixel + 1] !== label ||
            labels[pixel - width] !== label ||
            labels[pixel + width] !== label) {
            boundary += 1;
        }
    });
    return boundary / Math.max(1, pixels.length);
}

function getDepthTransferBackgroundMedian(fields, labels, label, bounds) {
    const width = fields.width;
    const height = fields.height;
    const samples = [];
    const pad = clamp(Math.round(Math.min(width, height) / 70), 3, 16);
    const minX = Math.max(0, bounds.minX - pad);
    const maxX = Math.min(width - 1, bounds.maxX + pad);
    const minY = Math.max(0, bounds.minY - pad);
    const maxY = Math.min(height - 1, bounds.maxY + pad);
    for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
            if (x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY) continue;
            const index = y * width + x;
            if (labels[index] === label) continue;
            samples.push(fields.raw[index]);
        }
    }
    if (samples.length < 8) return NaN;
    samples.sort((a, b) => a - b);
    return samples[Math.floor(samples.length * 0.5)] || 0;
}

function traceDepthTransferComponents(fields, options) {
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const range = sanitizeDepthTransferRange(options && options.depthLow, options && options.depthHigh);
    const mergeTolerance = sanitizeDepthTransferMergeTolerance(options && options.depthMergeTolerance);
    const selectedMask = new Uint8Array(total);
    const labels = new Int32Array(total);
    labels.fill(-1);
    for (let index = 0; index < total; index += 1) {
        const value = fields.smooth[index];
        if (value >= range.depthLow && value <= range.depthHigh) selectedMask[index] = 1;
    }
    const components = [];
    const stack = [];
    const neighborOffsets = [-width, 1, width, -1, -width - 1, -width + 1, width + 1, width - 1];
    const barrierGradient = Math.max(0.035, mergeTolerance * 0.72);
    for (let start = 0; start < total; start += 1) {
        if (!selectedMask[start] || labels[start] >= 0) continue;
        const label = components.length;
        const pixels = [];
        labels[start] = label;
        stack.push(start);
        while (stack.length) {
            const pixel = stack.pop();
            pixels.push(pixel);
            const x = pixel % width;
            const y = Math.floor(pixel / width);
            for (let offsetIndex = 0; offsetIndex < neighborOffsets.length; offsetIndex += 1) {
                const neighbor = pixel + neighborOffsets[offsetIndex];
                if (neighbor < 0 || neighbor >= total || !selectedMask[neighbor] || labels[neighbor] >= 0) continue;
                const nx = neighbor % width;
                const ny = Math.floor(neighbor / width);
                if (Math.abs(nx - x) > 1 || Math.abs(ny - y) > 1) continue;
                const depthDelta = Math.abs(fields.smooth[pixel] - fields.smooth[neighbor]);
                const localGradient = Math.max(fields.gradient[pixel], fields.gradient[neighbor]);
                if (depthDelta > mergeTolerance && localGradient > barrierGradient) continue;
                labels[neighbor] = label;
                stack.push(neighbor);
            }
        }
        components.push({ label, pixels });
    }
    return { labels, selectedMask, components, range, mergeTolerance };
}

function getDepthTransferPercentile(fields, pixels, percentile) {
    const values = [];
    (Array.isArray(pixels) ? pixels : []).forEach((pixel) => {
        values.push(fields.raw[pixel]);
    });
    if (!values.length) return 0;
    values.sort((a, b) => a - b);
    return values[clamp(Math.round((values.length - 1) * clamp(percentile, 0, 1)), 0, values.length - 1)] || 0;
}

function buildDepthTransferPreview(fields, labels, selectedMask, acceptedComponents, options, maxDimension) {
    const sourceWidth = fields.width;
    const sourceHeight = fields.height;
    const previewMax = clamp(Math.round(toNumber(maxDimension, 512)), 96, 768);
    const scale = Math.min(1, previewMax / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const selectedData = new Uint8ClampedArray(width * height * 4);
    const bandsData = new Uint8ClampedArray(width * height * 4);
    const boundariesData = new Uint8ClampedArray(width * height * 4);
    const accepted = {};
    (Array.isArray(acceptedComponents) ? acceptedComponents : []).forEach((component) => {
        accepted[component.label] = component;
    });
    const levels = sanitizeDepthTransferLevels(options && options.depthLevels);
    for (let y = 0; y < height; y += 1) {
        const sourceY = Math.min(sourceHeight - 1, Math.max(0, Math.floor(((y + 0.5) * sourceHeight) / height)));
        for (let x = 0; x < width; x += 1) {
            const sourceX = Math.min(sourceWidth - 1, Math.max(0, Math.floor(((x + 0.5) * sourceWidth) / width)));
            const sourceIndex = sourceY * sourceWidth + sourceX;
            const offset = (y * width + x) * 4;
            const gray = Math.round(clamp(fields.raw[sourceIndex], 0, 1) * 180 + 28);
            const isSelected = !!(selectedMask && selectedMask[sourceIndex]);
            selectedData[offset] = isSelected ? 48 : Math.round(gray * 0.58);
            selectedData[offset + 1] = isSelected ? 218 : Math.round(gray * 0.58);
            selectedData[offset + 2] = isSelected ? 244 : Math.round(gray * 0.58);
            selectedData[offset + 3] = 255;
            const label = labels && labels[sourceIndex];
            const component = label >= 0 ? accepted[label] : null;
            if (component) {
                const color = getDepthTransferColor(component.levelIndex, levels);
                bandsData[offset] = Math.round(color[0] * 0.78 + gray * 0.22);
                bandsData[offset + 1] = Math.round(color[1] * 0.78 + gray * 0.22);
                bandsData[offset + 2] = Math.round(color[2] * 0.78 + gray * 0.22);
                bandsData[offset + 3] = 255;
            } else {
                bandsData[offset] = Math.round(gray * 0.52);
                bandsData[offset + 1] = Math.round(gray * 0.52);
                bandsData[offset + 2] = Math.round(gray * 0.52);
                bandsData[offset + 3] = 255;
            }
            let boundary = false;
            if (component) {
                if (sourceX <= 0 || sourceX >= sourceWidth - 1 || sourceY <= 0 || sourceY >= sourceHeight - 1 ||
                    labels[sourceIndex - 1] !== label ||
                    labels[sourceIndex + 1] !== label ||
                    labels[sourceIndex - sourceWidth] !== label ||
                    labels[sourceIndex + sourceWidth] !== label) {
                    boundary = true;
                }
            }
            boundariesData[offset] = boundary ? 255 : gray;
            boundariesData[offset + 1] = boundary ? 68 : gray;
            boundariesData[offset + 2] = boundary ? 48 : gray;
            boundariesData[offset + 3] = 255;
        }
    }
    return {
        width,
        height,
        sourceWidth,
        sourceHeight,
        format: 'rgba8-depth-transfer',
        data: bandsData,
        selectedData,
        bandsData,
        boundariesData
    };
}

function collectDepthTransferAreas(extracted, message) {
    if (!extracted || !extracted.scores || !extracted.width || !extracted.height) {
        return {
            areas: [],
            depthTransferPreview: null,
            depthTransferDiagnostics: {
                selectedPixelCount: 0,
                componentCount: 0,
                acceptedAreaCount: 0,
                rejectedTooSmallCount: 0,
                rejectedLowContrastCount: 0,
                rejectedEdgeOnlyCount: 0,
                rejectedTraceFailedCount: 0,
                sameLevelNeighborPairs: 0,
                altitudeSeparationAdjustedCount: 0,
                localAltitudeSeparationThreshold: 0,
                intraIslandSplitCandidateCount: 0,
                intraIslandSplitAcceptedCount: 0,
                intraIslandSplitFallbackCount: 0,
                negativeThresholdComponentCount: 0,
                negativeCandidateCount: 0,
                negativeAcceptedAreaCount: 0
            }
        };
    }
    const range = sanitizeDepthTransferRange(message && message.depthLow, message && message.depthHigh);
    const levels = sanitizeDepthTransferLevels(message && message.depthLevels);
    const mergeTolerance = sanitizeDepthTransferMergeTolerance(message && message.depthMergeTolerance);
    const minAreaScale = sanitizeDepthTransferMinAreaScale(message && message.depthMinAreaScale);
    const maxAreas = clamp(Math.round(toNumber(message && message.maxAreas, 72)), 1, 128);
    const maxPoints = clamp(Math.round(toNumber(message && message.maxPointsPerArea, 72)), 24, 180);
    const maxHeightM = Math.max(0.5, Math.abs(toNumber(message && message.maxHeightM, 12)));
    const groundHeightM = toNumber(message && message.groundHeightM, 0);
    const fields = buildDepthTransferFields(extracted);
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const traced = traceDepthTransferComponents(fields, {
        depthLow: range.depthLow,
        depthHigh: range.depthHigh,
        depthMergeTolerance: mergeTolerance
    });
    const diagnostics = {
        selectedPixelCount: 0,
        componentCount: traced.components.length,
        acceptedAreaCount: 0,
        rejectedTooSmallCount: 0,
        rejectedLowContrastCount: 0,
        rejectedEdgeOnlyCount: 0,
        rejectedTraceFailedCount: 0,
        depthLow: Math.round(range.depthLow * 1000) / 1000,
        depthHigh: Math.round(range.depthHigh * 1000) / 1000,
        depthLevels: levels,
        depthMergeTolerance: Math.round(mergeTolerance * 1000) / 1000,
        depthMinAreaScale: Math.round(minAreaScale * 100) / 100
    };
    for (let index = 0; index < total; index += 1) {
        if (traced.selectedMask[index]) diagnostics.selectedPixelCount += 1;
    }
    const minPixels = Math.max(10, Math.round(total * 0.00018 * minAreaScale));
    const contrastCut = 0.02;
    const span = Math.max(0.001, range.depthHigh - range.depthLow);
    const mark = new Uint8Array(total);
    const acceptedComponents = [];
    traced.components.forEach((component) => {
        const pixels = Array.isArray(component && component.pixels) ? component.pixels : [];
        if (pixels.length < minPixels) {
            diagnostics.rejectedTooSmallCount += 1;
            return;
        }
        const bounds = pixelBounds(pixels, width);
        const boxWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
        const boxHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
        const fillRatio = pixels.length / Math.max(1, boxWidth * boxHeight);
        const aspect = Math.max(boxWidth, boxHeight) / Math.max(1, Math.min(boxWidth, boxHeight));
        const boundaryRatio = getDepthTransferBoundaryRatio(pixels, traced.labels, width, height, component.label);
        if (fillRatio < 0.15 || (fillRatio < 0.3 && aspect > 8) || (boundaryRatio > 0.82 && fillRatio < 0.34)) {
            diagnostics.rejectedEdgeOnlyCount += 1;
            return;
        }
        let sum = 0;
        pixels.forEach((pixel) => {
            sum += fields.raw[pixel];
            mark[pixel] = 1;
        });
        const mean = sum / Math.max(1, pixels.length);
        const background = getDepthTransferBackgroundMedian(fields, traced.labels, component.label, bounds);
        const contrast = Number.isFinite(background) ? Math.abs(mean - background) : 0;
        const areaRatio = pixels.length / Math.max(1, total);
        if (contrast < contrastCut || (areaRatio > 0.18 && contrast < contrastCut * 1.7)) {
            diagnostics.rejectedLowContrastCount += 1;
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            return;
        }
        const polygon = buildBoundaryTracePolygon(pixels, mark, width, height, maxPoints);
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        if (!polygon || polygon.length < 3 || polygonArea(polygon) <= 0.000001) {
            diagnostics.rejectedTraceFailedCount += 1;
            return;
        }
        const p85 = getDepthTransferPercentile(fields, pixels, 0.85);
        const levelRatio = clamp((p85 - range.depthLow) / span, 0, 1);
        const levelIndex = clamp(Math.round(levelRatio * (levels - 1)), 0, levels - 1);
        const altitudeRatio = (levelIndex + 1) / levels;
        const altitudeM = groundHeightM + altitudeRatio * (maxHeightM - groundHeightM);
        const confidence = clamp(0.48 + contrast * 2 + fillRatio * 0.22, 0.25, 0.98);
        acceptedComponents.push({
            label: component.label,
            pixels: pixels.length,
            polygon,
            altitudeM,
            levelIndex,
            p85,
            contrast,
            confidence,
            source: 'depth-transfer',
            name: 'Depth L' + (levelIndex + 1) + ' ' + formatSignedMeters(altitudeM - groundHeightM)
        });
    });
    acceptedComponents.sort((a, b) => {
        if (b.levelIndex !== a.levelIndex) return b.levelIndex - a.levelIndex;
        return b.pixels - a.pixels;
    });
    const finalComponents = acceptedComponents.slice(0, maxAreas);
    diagnostics.acceptedAreaCount = finalComponents.length;
    const areas = finalComponents.map((component) => ({
        points: component.polygon,
        altitudeM: component.altitudeM,
        confidence: Math.round(component.confidence * 1000) / 1000,
        source: component.source,
        label: component.name
    }));
    const preview = (message && message.debugDepthTransferPreview) || (message && message.debugDepthPreview)
        ? buildDepthTransferPreview(fields, traced.labels, traced.selectedMask, finalComponents, {
            depthLevels: levels
        }, 512)
        : null;
    return {
        areas,
        depthTransferPreview: preview,
        depthTransferDiagnostics: diagnostics
    };
}

function buildDepthTransferResult(extracted, message, context) {
    const startedAt = context && context.startedAt || nowMs();
    const segmentStartedAt = nowMs();
    const transfer = collectDepthTransferAreas(extracted, message);
    const finishedAt = nowMs();
    const rawDepthMap = context && context.rawDepthMap || buildRawDepthMap(extracted);
    const rawDepthPreview = buildRawDepthPreview(extracted, 512);
    const areas = Array.isArray(transfer && transfer.areas) ? transfer.areas : [];
    const analysisSize = context && context.analysisSize || {
        inputWidth: Math.max(0, Math.round(toNumber(message && message.inputWidth, 0))),
        inputHeight: Math.max(0, Math.round(toNumber(message && message.inputHeight, 0))),
        depthWidth: Math.max(0, Math.round(toNumber(extracted && extracted.width, 0))),
        depthHeight: Math.max(0, Math.round(toNumber(extracted && extracted.height, 0))),
        analysisMaxDimension: Math.max(0, Math.round(toNumber(message && message.analysisMaxDimension, 0)))
    };
    return {
        backend: context && context.backend || 'browser-local-depth-transfer-v1',
        model: context && context.model || 'cached-raw-depth-transfer',
        width: extracted.width,
        height: extracted.height,
        heightAreas: areas,
        rawDepthPreview,
        rawDepthMap,
        depthTransferPreview: transfer.depthTransferPreview || null,
        depthTransferDiagnostics: transfer.depthTransferDiagnostics || null,
        depthModelUsed: context && context.depthModelUsed || '',
        depthBackendUsed: context && context.depthBackendUsed || '',
        depthFallbackChain: context && context.depthFallbackChain || [],
        analysisSize,
        timings: {
            totalMs: Math.round(finishedAt - startedAt),
            readPixelsMs: Math.max(0, Math.round(toNumber(context && context.readPixelsMs, 0))),
            modelMs: Math.max(0, Math.round(toNumber(context && context.modelMs, 0))),
            detectorMs: 0,
            samMs: 0,
            sam2Ms: 0,
            edgeSnapMs: 0,
            segmentMs: Math.round(finishedAt - segmentStartedAt)
        },
        diagnostics: {
            qualityMode: sanitizeQualityMode(message && message.qualityMode),
            edgePrecision: sanitizeEdgePrecision(message && message.edgePrecision),
            analysisMaxDimension: Math.max(0, Math.round(toNumber(message && message.analysisMaxDimension, 0))),
            depthModel: context && context.depthModelUsed || '',
            depthModelUsed: context && context.depthModelUsed || '',
            depthBackendUsed: context && context.depthBackendUsed || '',
            depthFallbackChain: context && context.depthFallbackChain || [],
            depthFallbackOccurred: !!(context && context.depthFallbackOccurred),
            analysisSize,
            shadowNeutralizationDisabled: true,
            faithfulDepthExtractor: 'depth-transfer-v1',
            faithfulDepthAreas: areas.length,
            depthTransferDiagnostics: transfer.depthTransferDiagnostics || null,
            tileCount: 0,
            recallCandidates: 0,
            detectorCandidates: 0,
            detectorAccepted: 0,
            samAccepted: 0,
            samRejected: 0,
            fallbackAccepted: 0,
            edgeGraphAccepted: 0,
            suppressedGround: 0,
            detectorTileFailures: 0,
            perspectiveEnabled: false,
            perspectiveStrength: 0,
            perspectiveSamples: 0
        },
        warnings: areas.length ? [] : ['Faithful Depth transfer found no usable selected depth areas.']
    };
}

function generateDepthTransferDraftFromRawMap(message, startedAt) {
    const extracted = extractDepthScoresFromRawDepthMap(message && message.rawDepthMap);
    return buildDepthTransferResult(extracted, Object.assign({}, message || {}, {
        qualityMode: 'faithful'
    }), {
        startedAt,
        rawDepthMap: buildRawDepthMap(extracted),
        backend: 'browser-local-depth-transfer-v1',
        model: 'cached-raw-depth-transfer',
        analysisSize: message && message.analysisSize || null
    });
}

function sanitizeDepthIslandLocalContrast(value) {
    return clamp(toNumber(value, 0.08), 0.001, 0.3);
}

function sanitizeDepthIslandDetailScale(value) {
    return clamp(toNumber(value, 1), 0.5, 4);
}

function sanitizeDepthIslandMinAreaScale(value) {
    return clamp(toNumber(value, 1), 0.1, 3);
}

function buildDepthIslandFields(extracted, detailScale) {
    const width = Math.max(1, Math.round(toNumber(extracted && extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted && extracted.height, 1)));
    const total = width * height;
    const raw = new Float32Array(total);
    const source = extracted && extracted.scores;
    for (let index = 0; index < total; index += 1) {
        raw[index] = clamp(toNumber(source && source[index], 0), 0, 1);
    }
    const globalMedianRaw = quantiles(raw, [0.5])[0] || 0;
    const blur = boxBlurFloat(raw, width, height, detailScale >= 1.4 ? 0 : 1);
    const smooth = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        smooth[index] = raw[index] * 0.86 + blur[index] * 0.14;
    }
    const backgroundRadius = clamp(Math.round(Math.min(width, height) / (13 + detailScale * 5)), 7, 30);
    const localFloor = minFilterFloat(smooth, width, height, backgroundRadius);
    const localBackground = boxBlurFloat(localFloor, width, height, clamp(Math.round(backgroundRadius * 0.45), 2, 14));
    const invertedSmooth = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        invertedSmooth[index] = 1 - smooth[index];
    }
    const invertedFloor = minFilterFloat(invertedSmooth, width, height, backgroundRadius);
    const localCeilingSource = boxBlurFloat(invertedFloor, width, height, clamp(Math.round(backgroundRadius * 0.45), 2, 14));
    const craterRadius = clamp(Math.round(Math.min(width, height) / (34 + detailScale * 8)), 4, 18);
    const craterCeiling = new Float32Array(total);
    const craterCeilingRaw = minFilterFloat(invertedSmooth, width, height, craterRadius);
    const craterCeilingBlur = boxBlurFloat(craterCeilingRaw, width, height, clamp(Math.round(craterRadius * 0.32), 1, 6));
    const fineCraterRadius = clamp(Math.round(Math.min(width, height) / (58 + detailScale * 11)), 2, 10);
    const fineCraterCeiling = new Float32Array(total);
    const fineCraterCeilingRaw = minFilterFloat(invertedSmooth, width, height, fineCraterRadius);
    const fineCraterCeilingBlur = boxBlurFloat(fineCraterCeilingRaw, width, height, clamp(Math.round(fineCraterRadius * 0.25), 1, 4));
    for (let index = 0; index < total; index += 1) {
        craterCeiling[index] = 1 - craterCeilingBlur[index];
        fineCraterCeiling[index] = 1 - fineCraterCeilingBlur[index];
    }
    const prominence = new Float32Array(total);
    const depression = new Float32Array(total);
    const craterProminence = new Float32Array(total);
    const gradient = new Float32Array(total);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const index = y * width + x;
            const left = raw[y * width + Math.max(0, x - 1)];
            const right = raw[y * width + Math.min(width - 1, x + 1)];
            const up = raw[Math.max(0, y - 1) * width + x];
            const down = raw[Math.min(height - 1, y + 1) * width + x];
            const dx = Math.abs(right - left);
            const dy = Math.abs(down - up);
            gradient[index] = Math.sqrt(dx * dx + dy * dy);
            prominence[index] = Math.max(0, smooth[index] - localBackground[index]);
            craterProminence[index] = Math.max(0, craterCeiling[index] - smooth[index], fineCraterCeiling[index] - smooth[index]);
            depression[index] = Math.max(0, (1 - localCeilingSource[index]) - smooth[index], craterProminence[index] * 1.18 - gradient[index] * 0.08);
        }
    }
    return {
        raw,
        smooth,
        localBackground,
        localCeiling: localCeilingSource,
        prominence,
        raisedProminence: prominence,
        depression,
        depressionProminence: depression,
        craterProminence,
        gradient,
        terrainGradient: gradient,
        width,
        height,
        globalMedianRaw
    };
}

function getDepthIslandThresholds(fields, localContrast) {
    const quantileLevels = [0.995, 0.985, 0.97, 0.94, 0.9, 0.84, 0.78, 0.7, 0.62, 0.54, 0.46, 0.38, 0.3, 0.22, 0.14];
    const prominenceQuantiles = quantiles(fields.prominence, quantileLevels);
    const fixed = [
        localContrast * 3,
        localContrast * 2.4,
        localContrast * 2,
        localContrast * 1.65,
        localContrast * 1.35,
        localContrast * 1.15,
        localContrast
    ];
    const values = prominenceQuantiles.concat(fixed)
        .filter((value) => Number.isFinite(value) && value >= localContrast * 0.98);
    values.sort((a, b) => b - a);
    const thresholds = [];
    values.forEach((value) => {
        const rounded = Math.round(clamp(value, localContrast, 0.8) * 1000) / 1000;
        if (!thresholds.length || Math.abs(thresholds[thresholds.length - 1] - rounded) >= Math.max(0.006, localContrast * 0.12)) {
            thresholds.push(rounded);
        }
    });
    if (!thresholds.some((value) => Math.abs(value - localContrast) < 0.001)) {
        thresholds.push(Math.round(localContrast * 1000) / 1000);
    }
    return thresholds;
}

function getDepthRawPlateauThresholds(fields, localContrast) {
    const levels = [0.98, 0.94, 0.9, 0.86, 0.82, 0.78, 0.74, 0.7, 0.66, 0.62, 0.58, 0.54, 0.5, 0.46];
    const values = quantiles(fields.smooth || fields.raw, levels);
    const median = clamp(toNumber(fields && fields.globalMedianRaw, 0.5), 0, 1);
    const fixed = [
        median + Math.max(0.004, localContrast * 0.12),
        median + Math.max(0.007, localContrast * 0.22),
        median + Math.max(0.012, localContrast * 0.38),
        median + Math.max(0.018, localContrast * 0.58),
        median + Math.max(0.026, localContrast * 0.82)
    ];
    const minThreshold = Math.max(0.012, median + Math.max(0.003, localContrast * 0.08));
    const thresholds = values.concat(fixed)
        .filter((value) => Number.isFinite(value) && value >= minThreshold && value <= 0.995)
        .map((value) => Math.round(clamp(value, 0, 1) * 1000) / 1000)
        .sort((a, b) => b - a);
    const output = [];
    thresholds.forEach((value) => {
        if (!output.length || Math.abs(output[output.length - 1] - value) >= Math.max(0.005, localContrast * 0.1)) {
            output.push(value);
        }
    });
    return output.slice(0, 14);
}

function getDepthIslandBackgroundMedian(fields, mark, bounds) {
    const width = fields.width;
    const height = fields.height;
    const samples = [];
    const pad = clamp(Math.round(Math.min(width, height) / 70), 3, 18);
    const minX = Math.max(0, bounds.minX - pad);
    const maxX = Math.min(width - 1, bounds.maxX + pad);
    const minY = Math.max(0, bounds.minY - pad);
    const maxY = Math.min(height - 1, bounds.maxY + pad);
    for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
            const index = y * width + x;
            if (mark[index]) continue;
            samples.push(fields.raw[index]);
        }
    }
    if (samples.length < 8) return NaN;
    samples.sort((a, b) => a - b);
    return samples[Math.floor(samples.length * 0.5)] || 0;
}

function getDepthIslandOuterRingMedian(fields, mark, bounds) {
    const width = fields.width;
    const height = fields.height;
    const samples = [];
    const pad = clamp(Math.round(Math.min(width, height) / 42), 4, 22);
    const minX = Math.max(0, bounds.minX - pad);
    const maxX = Math.min(width - 1, bounds.maxX + pad);
    const minY = Math.max(0, bounds.minY - pad);
    const maxY = Math.min(height - 1, bounds.maxY + pad);
    for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
            if (x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY) continue;
            const index = y * width + x;
            if (mark[index]) continue;
            samples.push(fields.raw[index]);
        }
    }
    if (samples.length < 8) return NaN;
    samples.sort((a, b) => a - b);
    return samples[Math.floor(samples.length * 0.5)] || 0;
}

function getDepthIslandRawStats(fields, pixels, bounds) {
    const values = [];
    let sumRaw = 0;
    let sumX = 0;
    let sumY = 0;
    (Array.isArray(pixels) ? pixels : []).forEach((pixel) => {
        const value = clamp(toNumber(fields && fields.raw && fields.raw[pixel], 0), 0, 1);
        values.push(value);
        sumRaw += value;
        sumX += pixel % fields.width;
        sumY += Math.floor(pixel / fields.width);
    });
    if (!values.length) {
        return {
            p15: 0,
            p25: 0,
            p50: 0,
            p75: 0,
            p85: 0,
            p90: 0,
            meanRaw: 0,
            heightDepth: 0,
            centroidX: 0,
            centroidY: 0,
            bounds: bounds || { minX: 0, minY: 0, maxX: 0, maxY: 0 }
        };
    }
    values.sort((a, b) => a - b);
    function percentile(value) {
        return values[clamp(Math.round((values.length - 1) * clamp(value, 0, 1)), 0, values.length - 1)] || 0;
    }
    const p50 = percentile(0.5);
    const p15 = percentile(0.15);
    const p25 = percentile(0.25);
    const p75 = percentile(0.75);
    const p85 = percentile(0.85);
    const p90 = percentile(0.9);
    const meanRaw = sumRaw / values.length;
    return {
        p15,
        p25,
        p50,
        p75,
        p85,
        p90,
        meanRaw,
        heightDepth: clamp(p75 * 0.42 + p85 * 0.58, 0, 1),
        centroidX: sumX / values.length,
        centroidY: sumY / values.length,
        bounds: bounds || pixelBounds(pixels, fields.width)
    };
}

function traceDepthIslandThresholdComponents(fields, threshold, localContrast, detailScale, componentField) {
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const values = componentField || fields.prominence;
    const labels = new Int32Array(total);
    labels.fill(-1);
    const components = [];
    const stack = [];
    const neighborOffsets = [-width, 1, width, -1, -width - 1, -width + 1, width + 1, width - 1];
    const barrierGradient = clamp(localContrast * (0.55 + detailScale * 0.15), 0.02, 0.16);
    const stepCut = clamp(localContrast * (1.25 + detailScale * 0.2), 0.04, 0.24);
    for (let start = 0; start < total; start += 1) {
        if (values[start] < threshold || labels[start] >= 0) continue;
        const label = components.length;
        const pixels = [];
        labels[start] = label;
        stack.push(start);
        while (stack.length) {
            const pixel = stack.pop();
            pixels.push(pixel);
            const x = pixel % width;
            const y = Math.floor(pixel / width);
            for (let offsetIndex = 0; offsetIndex < neighborOffsets.length; offsetIndex += 1) {
                const neighbor = pixel + neighborOffsets[offsetIndex];
                if (neighbor < 0 || neighbor >= total || labels[neighbor] >= 0 || values[neighbor] < threshold) continue;
                const nx = neighbor % width;
                const ny = Math.floor(neighbor / width);
                if (Math.abs(nx - x) > 1 || Math.abs(ny - y) > 1) continue;
                const depthDelta = Math.abs(fields.smooth[pixel] - fields.smooth[neighbor]);
                const localGradient = Math.max(fields.gradient[pixel], fields.gradient[neighbor]);
                if (depthDelta > stepCut && localGradient > barrierGradient) continue;
                labels[neighbor] = label;
                stack.push(neighbor);
            }
        }
        components.push({ threshold, pixels });
    }
    return components;
}

function classifyDepthTerrainDepressionCandidate(stats, localDelta, componentContrast, fillRatio, aspect, boundaryRatio, areaRatio, localContrast, minPixels, pixelCount, terrainHint) {
    const count = Math.max(0, Math.round(toNumber(pixelCount, 0)));
    const hint = String(terrainHint || '').trim().toLowerCase();
    const craterHint = hint === 'crater' || hint === 'round-crater';
    const elongated = aspect >= 3.2 && count >= Math.max(12, Math.round(toNumber(minPixels, 10) * 1.15));
    const narrowNetwork = aspect >= 1.55 &&
        fillRatio <= 0.3 &&
        areaRatio <= 0.18 &&
        count >= Math.max(18, Math.round(toNumber(minPixels, 10) * 1.35));
    const trenchLike = (elongated || narrowNetwork) &&
        areaRatio <= 0.42 &&
        localDelta >= localContrast * 0.55 &&
        componentContrast >= localContrast * 0.72 &&
        boundaryRatio <= 0.98;
    const compactCraterLike = aspect <= 4.8 &&
        fillRatio >= 0.15 &&
        areaRatio <= 0.055 &&
        localDelta >= Math.max(0.007, localContrast * 0.58) &&
        componentContrast >= Math.max(0.007, localContrast * 0.68) &&
        boundaryRatio <= 0.98 &&
        count >= Math.max(10, Math.round(toNumber(minPixels, 10) * 0.75)) &&
        toNumber(stats && stats.p25, 0) <= toNumber(stats && stats.p50, 0.5);
    const weakRoundCraterLike = craterHint &&
        aspect <= 5.5 &&
        fillRatio >= 0.12 &&
        areaRatio <= 0.04 &&
        localDelta >= Math.max(0.0016, localContrast * 0.2) &&
        componentContrast >= Math.max(0.0018, localContrast * 0.24) &&
        boundaryRatio <= 0.985 &&
        count >= Math.max(8, Math.round(toNumber(minPixels, 10) * 0.55));
    const craterLike = aspect <= 3.8 &&
        fillRatio >= 0.18 &&
        areaRatio <= 0.2 &&
        localDelta >= Math.max(0.007, localContrast * 0.68) &&
        componentContrast >= Math.max(0.007, localContrast * 0.78) &&
        toNumber(stats && stats.p25, 0) <= toNumber(stats && stats.meanRaw, 0.5);
    const basinLike = !trenchLike &&
        areaRatio <= 0.28 &&
        localDelta >= Math.max(0.008, localContrast * 0.92) &&
        componentContrast >= Math.max(0.008, localContrast * 0.95);
    if (trenchLike) return { supported: true, terrainKind: 'ravine', trenchLike, craterLike: false, basinLike };
    if (craterLike || compactCraterLike || weakRoundCraterLike) return { supported: true, terrainKind: 'crater', trenchLike: false, craterLike: craterLike || compactCraterLike || weakRoundCraterLike, basinLike };
    if (basinLike) return { supported: true, terrainKind: 'depression', trenchLike: false, craterLike: false, basinLike };
    return { supported: false, terrainKind: '', trenchLike: false, craterLike: false, basinLike: false };
}

function measureDepthCraterMaskSupport(fields, mark, bounds, stats) {
    const width = fields.width;
    const height = fields.height;
    const boxWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
    const boxHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
    const radius = Math.max(2, Math.min(boxWidth, boxHeight) * 0.5);
    const coreRadius = Math.max(1.5, radius * 0.34);
    const ringInner = Math.max(coreRadius + 1, radius * 0.68);
    const ringOuter = Math.max(ringInner + 1, radius * 1.12);
    const cx = clamp(toNumber(stats && stats.centroidX, (bounds.minX + bounds.maxX) * 0.5), bounds.minX, bounds.maxX);
    const cy = clamp(toNumber(stats && stats.centroidY, (bounds.minY + bounds.maxY) * 0.5), bounds.minY, bounds.maxY);
    const x0 = Math.max(0, Math.floor(cx - ringOuter));
    const x1 = Math.min(width - 1, Math.ceil(cx + ringOuter));
    const y0 = Math.max(0, Math.floor(cy - ringOuter));
    const y1 = Math.min(height - 1, Math.ceil(cy + ringOuter));
    let coreCount = 0;
    let coreMarked = 0;
    let coreSum = 0;
    let ringCount = 0;
    let ringSum = 0;
    for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
            const dx = x - cx;
            const dy = y - cy;
            const distance = Math.sqrt(dx * dx + dy * dy);
            const index = y * width + x;
            if (distance <= coreRadius) {
                coreCount += 1;
                coreSum += fields.smooth[index];
                if (mark[index]) coreMarked += 1;
            } else if (distance >= ringInner && distance <= ringOuter) {
                ringCount += 1;
                ringSum += fields.smooth[index];
            }
        }
    }
    if (coreCount < 4 || ringCount < 8) return null;
    const coreMean = coreSum / coreCount;
    const ringMean = ringSum / ringCount;
    return {
        coreCoverage: coreMarked / coreCount,
        coreMean,
        ringMean,
        centerDrop: ringMean - coreMean
    };
}

function expandDepthIslandPlateauPixels(fields, pixels, options) {
    const depthPolarity = options && options.depthPolarity === 'negative' ? 'negative' : 'positive';
    if (depthPolarity !== 'positive' || !Array.isArray(pixels) || pixels.length < 16) {
        return { pixels, addedPixels: 0 };
    }
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const localContrast = sanitizeDepthIslandLocalContrast(options && options.localContrast);
    const detailScale = sanitizeDepthIslandDetailScale(options && options.detailScale);
    const bounds = pixelBounds(pixels, width);
    const seedBoxWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
    const seedBoxHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
    const seedFillRatio = pixels.length / Math.max(1, seedBoxWidth * seedBoxHeight);
    if (seedFillRatio > 0.48 && pixels.length > Math.max(24, total * 0.0008)) {
        return { pixels, addedPixels: 0 };
    }
    const values = [];
    pixels.forEach((pixel) => {
        const value = fields.smooth[pixel];
        if (Number.isFinite(value)) values.push(value);
    });
    if (values.length < 8) return { pixels, addedPixels: 0 };
    values.sort((a, b) => a - b);
    function percentile(fraction) {
        return values[clamp(Math.round((values.length - 1) * clamp(fraction, 0, 1)), 0, values.length - 1)] || 0;
    }
    const p12 = percentile(0.12);
    const p50 = percentile(0.5);
    const p88 = percentile(0.88);
    const spread = Math.max(0.004, p88 - p12);
    const seedMark = new Uint8Array(total);
    pixels.forEach((pixel) => {
        if (pixel >= 0 && pixel < total) seedMark[pixel] = 1;
    });
    const seedOuterBackground = getDepthIslandOuterRingMedian(fields, seedMark, bounds);
    const seedOuterDelta = Number.isFinite(seedOuterBackground)
        ? Math.max(p50 - seedOuterBackground, (p88 - seedOuterBackground) * 0.72)
        : localContrast;
    if (seedOuterDelta < Math.max(0.004, localContrast * 0.16)) {
        return { pixels, addedPixels: 0 };
    }
    const tolerance = clamp(localContrast * (1.15 + detailScale * 0.22) + spread * 1.65, 0.012, 0.18);
    const stepCut = clamp(localContrast * (0.9 + detailScale * 0.14) + spread * 0.8, 0.01, 0.12);
    const barrierGradient = clamp(localContrast * (1.2 + detailScale * 0.16) + 0.012, 0.024, 0.18);
    const lowerDepth = clamp(p12 - tolerance * 0.9, 0, 1);
    const upperDepth = clamp(p88 + tolerance * 1.25, 0, 1);
    const minSupport = Math.max(0.001, localContrast * 0.06);
    const supportRise = Math.max(0.0015, localContrast * 0.1);
    const pad = clamp(
        Math.round(Math.sqrt(pixels.length) * 0.55 + Math.min(width, height) * (0.018 + detailScale * 0.006)),
        6,
        Math.max(8, Math.round(Math.min(width, height) * 0.22))
    );
    const minX = Math.max(0, bounds.minX - pad);
    const maxX = Math.min(width - 1, bounds.maxX + pad);
    const minY = Math.max(0, bounds.minY - pad);
    const maxY = Math.min(height - 1, bounds.maxY + pad);
    const windowArea = Math.max(1, (maxX - minX + 1) * (maxY - minY + 1));
    const maxPixels = Math.min(windowArea, Math.max(pixels.length * 14, Math.round(total * 0.16)));
    const visited = new Uint8Array(total);
    const accepted = new Uint8Array(total);
    const queue = [];
    const expanded = [];
    pixels.forEach((pixel) => {
        if (pixel < 0 || pixel >= total || accepted[pixel]) return;
        accepted[pixel] = 1;
        visited[pixel] = 1;
        queue.push(pixel);
        expanded.push(pixel);
    });
    const neighborOffsets = [-width, 1, width, -1, -width - 1, -width + 1, width + 1, width - 1];
    let queueIndex = 0;
    while (queueIndex < queue.length && expanded.length < maxPixels) {
        const pixel = queue[queueIndex];
        queueIndex += 1;
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        const currentDepth = fields.smooth[pixel];
        for (let offsetIndex = 0; offsetIndex < neighborOffsets.length; offsetIndex += 1) {
            const neighbor = pixel + neighborOffsets[offsetIndex];
            if (neighbor < 0 || neighbor >= total || visited[neighbor]) continue;
            const nx = neighbor % width;
            const ny = Math.floor(neighbor / width);
            if (Math.abs(nx - x) > 1 || Math.abs(ny - y) > 1) continue;
            if (nx < minX || nx > maxX || ny < minY || ny > maxY) continue;
            visited[neighbor] = 1;
            const depth = fields.smooth[neighbor];
            if (depth < lowerDepth || depth > upperDepth) continue;
            const seedDelta = Math.abs(depth - p50);
            const stepDelta = Math.abs(depth - currentDepth);
            const localGradient = Math.max(fields.gradient[pixel], fields.gradient[neighbor]);
            if (localGradient > barrierGradient && stepDelta > stepCut) continue;
            const samePlateau = seedDelta <= tolerance ||
                (depth >= p12 - tolerance * 0.42 && depth <= p88 + tolerance * 0.8);
            if (!samePlateau) continue;
            const supported = fields.prominence[neighbor] >= minSupport ||
                depth >= fields.localBackground[neighbor] + supportRise ||
                (depth >= p50 - tolerance * 0.55 && fields.gradient[neighbor] <= barrierGradient * 0.62);
            if (!supported) continue;
            accepted[neighbor] = 1;
            queue.push(neighbor);
            expanded.push(neighbor);
            if (expanded.length >= maxPixels) break;
        }
    }
    const addedPixels = expanded.length - pixels.length;
    if (addedPixels < Math.max(4, Math.round(pixels.length * 0.08))) {
        return { pixels, addedPixels: 0 };
    }
    let clippedTouchCount = 0;
    expanded.forEach((pixel) => {
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        if ((minX > 0 && x === minX) ||
                (maxX < width - 1 && x === maxX) ||
                (minY > 0 && y === minY) ||
                (maxY < height - 1 && y === maxY)) {
            clippedTouchCount += 1;
        }
    });
    if (expanded.length >= maxPixels || clippedTouchCount > Math.max(12, Math.round(Math.sqrt(expanded.length) * 1.6))) {
        return { pixels, addedPixels: 0 };
    }
    return { pixels: expanded, addedPixels };
}

function buildDepthIslandCandidate(fields, pixels, threshold, options, scratch) {
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const localContrast = sanitizeDepthIslandLocalContrast(options && options.localContrast);
    const minPixels = Math.max(10, Math.round(total * 0.00018 * sanitizeDepthIslandMinAreaScale(options && options.minAreaScale)));
    const maxPoints = clamp(Math.round(toNumber(options && options.maxPoints, 72)), 24, 180);
    const diagnostics = options && options.diagnostics;
    const depthPolarity = options && options.depthPolarity === 'negative' ? 'negative' : 'positive';
    const componentField = options && options.componentField || fields.prominence;
    const terrainHint = String(options && options.terrainHint || '').trim().toLowerCase();
    const rawPlateauMode = terrainHint === 'raw-plateau';
    if (!Array.isArray(pixels) || pixels.length < minPixels) {
        if (diagnostics) diagnostics.rejectedTooSmallCount += 1;
        return null;
    }
    let plateauAddedPixels = 0;
    const plateauExpansion = rawPlateauMode ? null : expandDepthIslandPlateauPixels(fields, pixels, options);
    if (plateauExpansion && plateauExpansion.addedPixels > 0 && Array.isArray(plateauExpansion.pixels)) {
        pixels = plateauExpansion.pixels;
        plateauAddedPixels = plateauExpansion.addedPixels;
    }
    const bounds = pixelBounds(pixels, width);
    const boxWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
    const boxHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
    const fillRatio = pixels.length / Math.max(1, boxWidth * boxHeight);
    const aspect = Math.max(boxWidth, boxHeight) / Math.max(1, Math.min(boxWidth, boxHeight));
    const mark = scratch && scratch.mark || new Uint8Array(total);
    pixels.forEach((pixel) => { mark[pixel] = 1; });
    const boundaryRatio = getDepthTransferBoundaryRatio(pixels, mark, width, height, 1);
    let sumProminence = 0;
    pixels.forEach((pixel) => {
        sumProminence += componentField[pixel];
    });
    const stats = getDepthIslandRawStats(fields, pixels, bounds);
    const meanRaw = stats.meanRaw;
    const p85 = stats.p85;
    const meanProminence = sumProminence / Math.max(1, pixels.length);
    const innerBackground = getDepthIslandBackgroundMedian(fields, mark, bounds);
    const outerBackground = getDepthIslandOuterRingMedian(fields, mark, bounds);
    const background = depthPolarity === 'negative' && Number.isFinite(outerBackground)
        ? outerBackground
        : depthPolarity === 'positive' && Number.isFinite(outerBackground) && Number.isFinite(innerBackground)
        ? Math.min(innerBackground, outerBackground)
        : depthPolarity === 'positive' && Number.isFinite(outerBackground)
        ? outerBackground
        : innerBackground;
    const localDelta = Number.isFinite(background)
        ? depthPolarity === 'negative'
            ? Math.max(background - meanRaw, (background - stats.p25) * 0.72)
            : Math.max(meanRaw - background, (p85 - background) * 0.72)
        : 0;
    const componentContrast = Math.max(localDelta, meanProminence * 0.85);
    const areaRatio = pixels.length / Math.max(1, total);
    const terrainSupport = depthPolarity === 'negative'
        ? classifyDepthTerrainDepressionCandidate(stats, localDelta, componentContrast, fillRatio, aspect, boundaryRatio, areaRatio, localContrast, minPixels, pixels.length, terrainHint)
        : { supported: false, terrainKind: '' };
    const craterHinted = terrainHint === 'crater' || terrainHint === 'round-crater';
    const touchesImageEdge = bounds.minX <= 0 || bounds.maxX >= width - 1 || bounds.minY <= 0 || bounds.maxY >= height - 1;
    const edgeTouchCount = (bounds.minX <= 0 ? 1 : 0) + (bounds.maxX >= width - 1 ? 1 : 0) + (bounds.minY <= 0 ? 1 : 0) + (bounds.maxY >= height - 1 ? 1 : 0);
    if (depthPolarity === 'positive') {
        const positiveOuterDelta = Number.isFinite(outerBackground)
            ? Math.max(meanRaw - outerBackground, (p85 - outerBackground) * 0.72)
            : localDelta;
        const positiveSupportDelta = Math.max(localDelta, positiveOuterDelta);
        const spansMostMap = boxWidth >= width * 0.72 || boxHeight >= height * 0.72;
        if (rawPlateauMode) {
            const longEdgeAttached = touchesImageEdge &&
                (edgeTouchCount >= 2 || boxWidth >= width * 0.42 || boxHeight >= height * 0.42);
            const tooOpen = touchesImageEdge && (areaRatio > 0.075 || spansMostMap) &&
                positiveSupportDelta < Math.max(0.014, localContrast * 0.62);
            const tooBroad = areaRatio > 0.32 || (spansMostMap && areaRatio > 0.045);
            const edgeBackground = longEdgeAttached &&
                areaRatio > 0.018 &&
                positiveSupportDelta < Math.max(0.018, localContrast * 0.72);
            const tooWeak = positiveSupportDelta < Math.max(0.0045, localContrast * 0.16) &&
                meanProminence < Math.max(0.0025, localContrast * 0.18);
            if (tooOpen || tooBroad || edgeBackground || tooWeak) {
                if (diagnostics) diagnostics.rejectedRawPlateauBackgroundCount += 1;
                pixels.forEach((pixel) => { mark[pixel] = 0; });
                return null;
            }
        }
        const openPositiveBackground = !rawPlateauMode &&
            touchesImageEdge &&
            edgeTouchCount >= 2 &&
            areaRatio > 0.09 &&
            boxWidth > width * 0.45 &&
            boxHeight > height * 0.22 &&
            fillRatio < 0.62;
        if (openPositiveBackground) {
            if (diagnostics) diagnostics.rejectedPositiveBackgroundCount += 1;
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            return null;
        }
        const broadWeakPositive = areaRatio > 0.045 &&
            positiveSupportDelta < Math.max(0.005, localContrast * 0.3) &&
            meanProminence < localContrast * 0.72;
        const weakPlateauRectangle = plateauAddedPixels > 0 &&
            fillRatio > 0.68 &&
            areaRatio > 0.025 &&
            positiveSupportDelta < Math.max(0.006, localContrast * 0.42) &&
            meanProminence < localContrast * 0.9;
        if (broadWeakPositive || weakPlateauRectangle) {
            if (diagnostics) diagnostics.rejectedPositiveBackgroundCount += 1;
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            return null;
        }
    }
    const lowContrastDepressionMode = depthPolarity === 'negative' && localContrast < 0.012;
    if (depthPolarity === 'negative' &&
        touchesImageEdge &&
        !(terrainSupport.trenchLike && aspect >= 5.2 && fillRatio <= 0.24 && areaRatio > 0.0035)) {
        if (diagnostics) {
            diagnostics.rejectedLowContrastCount += 1;
            diagnostics.rejectedTerrainGradientCount += 1;
        }
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        return null;
    }
    if (depthPolarity === 'negative' &&
        touchesImageEdge &&
        areaRatio > 0.012 &&
        boxWidth > width * 0.18 &&
        boxHeight > height * 0.14 &&
        aspect < 4.5) {
        if (diagnostics) {
            diagnostics.rejectedLowContrastCount += 1;
            diagnostics.rejectedTerrainGradientCount += 1;
        }
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        return null;
    }
    if (depthPolarity === 'negative' &&
        touchesImageEdge &&
        areaRatio > 0.018 &&
        fillRatio > 0.32 &&
        aspect < 10 &&
        !(craterHinted && terrainSupport.craterLike && !terrainSupport.trenchLike)) {
        if (diagnostics) {
            diagnostics.rejectedLowContrastCount += 1;
            diagnostics.rejectedTerrainGradientCount += 1;
        }
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        return null;
    }
    if (lowContrastDepressionMode && !terrainSupport.trenchLike && !craterHinted) {
        if (diagnostics) {
            diagnostics.rejectedLowContrastCount += 1;
            diagnostics.rejectedCraterRingCount += 1;
            diagnostics.rejectedTerrainGradientCount += 1;
        }
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        return null;
    }
    if (depthPolarity === 'negative' && craterHinted && terrainSupport.craterLike && !terrainSupport.trenchLike) {
        const basinSupport = measureDepthCraterMaskSupport(fields, mark, bounds, stats);
        const tooBroadForLowContrastCrater = lowContrastDepressionMode && areaRatio > 0.018;
        const tooWeakForLowContrastCrater = lowContrastDepressionMode && componentContrast < Math.max(0.018, localContrast * 4);
        const minimumCoreCoverage = terrainHint === 'round-crater' ? 0.38 : 0.28;
        const minimumCenterDrop = terrainHint === 'round-crater'
            ? Math.max(0.0042, localContrast * 0.74)
            : Math.max(0.0035, localContrast * 0.64);
        if (!basinSupport ||
                tooBroadForLowContrastCrater ||
                tooWeakForLowContrastCrater ||
                basinSupport.coreCoverage < minimumCoreCoverage ||
                basinSupport.centerDrop < minimumCenterDrop) {
            if (diagnostics) {
                diagnostics.rejectedLowContrastCount += 1;
                diagnostics.rejectedCraterRingCount += 1;
                diagnostics.rejectedTerrainGradientCount += 1;
            }
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            return null;
        }
    }
    if (depthPolarity === 'negative' &&
            !terrainSupport.trenchLike &&
            aspect <= 2.6 &&
            fillRatio <= 0.52 &&
            areaRatio <= 0.08) {
        const ringSupport = measureDepthCraterMaskSupport(fields, mark, bounds, stats);
        const minimumCenterDrop = Math.max(0.0035, localContrast * 0.58);
        if (ringSupport && (ringSupport.coreCoverage < 0.2 || ringSupport.centerDrop < minimumCenterDrop)) {
            if (diagnostics) {
                diagnostics.rejectedLowContrastCount += 1;
                diagnostics.rejectedCraterRingCount += 1;
                diagnostics.rejectedTerrainGradientCount += 1;
            }
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            return null;
        }
    }
    let enclosedRaisedRatio = 0;
    if (depthPolarity === 'negative') {
        let enclosedRaisedPixels = 0;
        let enclosedNonComponentPixels = 0;
        for (let y = bounds.minY; y <= bounds.maxY; y += 1) {
            for (let x = bounds.minX; x <= bounds.maxX; x += 1) {
                const index = y * width + x;
                if (mark[index]) continue;
                enclosedNonComponentPixels += 1;
                if (fields.prominence[index] >= localContrast * 0.82 && fields.raw[index] >= meanRaw + localContrast * 0.72) {
                    enclosedRaisedPixels += 1;
                }
            }
        }
        enclosedRaisedRatio = enclosedRaisedPixels / Math.max(1, enclosedNonComponentPixels);
    }
    if (depthPolarity === 'negative' &&
        enclosedRaisedRatio > 0.12 &&
        !terrainSupport.trenchLike &&
        !terrainSupport.craterLike &&
        (!Number.isFinite(outerBackground) || outerBackground - meanRaw < localContrast * 0.55) &&
        areaRatio > 0.006) {
        if (diagnostics) {
            diagnostics.rejectedLowContrastCount += 1;
            diagnostics.rejectedTerrainGradientCount += 1;
        }
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        return null;
    }
    if (depthPolarity === 'negative' &&
        touchesImageEdge &&
        areaRatio > 0.025 &&
        !terrainSupport.trenchLike &&
        !terrainSupport.craterLike &&
        componentContrast < Math.max(0.012, localContrast * 1.2)) {
        if (diagnostics) {
            diagnostics.rejectedLowContrastCount += 1;
            diagnostics.rejectedTerrainGradientCount += 1;
        }
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        return null;
    }
    const edgeOnlyShape = fillRatio < 0.14 || (fillRatio < 0.28 && aspect > 8) || (boundaryRatio > 0.84 && fillRatio < 0.34);
    if (edgeOnlyShape && !(depthPolarity === 'negative' && terrainSupport.trenchLike)) {
        if (diagnostics) diagnostics.rejectedEdgeOnlyCount += 1;
        if (diagnostics && depthPolarity === 'negative') diagnostics.rejectedTerrainGradientCount += 1;
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        return null;
    }
    if (depthPolarity === 'negative' && !terrainSupport.supported && meanRaw >= toNumber(fields && fields.globalMedianRaw, 0.5) - Math.max(0.008, localContrast * 0.18)) {
        if (diagnostics) diagnostics.rejectedLowContrastCount += 1;
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        return null;
    }
    if (depthPolarity === 'negative' && areaRatio > (terrainSupport.trenchLike ? 0.42 : 0.28)) {
        if (diagnostics) diagnostics.rejectedLowContrastCount += 1;
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        return null;
    }
    const contrastFloor = depthPolarity === 'negative' && terrainSupport.supported
        ? terrainSupport.craterLike
            ? Math.max(0.0035, localContrast * 0.34)
            : localContrast * 0.72
        : localContrast;
    const broadWeakLimit = depthPolarity === 'negative'
        ? (terrainSupport.trenchLike ? 0.36 : 0.18)
        : 0.22;
    if (componentContrast < contrastFloor || (areaRatio > broadWeakLimit && componentContrast < localContrast * 1.45) || areaRatio > 0.48) {
        if (diagnostics) diagnostics.rejectedLowContrastCount += 1;
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        return null;
    }
    const polygon = buildBoundaryTracePolygon(pixels, mark, width, height, maxPoints);
    pixels.forEach((pixel) => { mark[pixel] = 0; });
    if (!polygon || polygon.length < 3 || polygonArea(polygon) <= 0.000001) {
        if (diagnostics) diagnostics.rejectedTraceFailedCount += 1;
        return null;
    }
    const terrainBoost = depthPolarity === 'negative'
        ? terrainSupport.terrainKind === 'ravine'
            ? 0.72
            : terrainSupport.terrainKind === 'crater'
            ? 0.6
            : terrainSupport.terrainKind === 'depression'
            ? 0.36
            : 0
        : 0;
    const score = Math.min(componentContrast, localContrast * 2.8) * 4.8
        + Math.min(1.15, Math.sqrt(areaRatio) * 5.2)
        + fillRatio * 0.22
        - threshold * 0.42
        + (rawPlateauMode ? 0.32 : 0)
        + terrainBoost;
    return {
        threshold,
        pixels,
        polygon,
        bounds,
        centroidX: stats.centroidX,
        centroidY: stats.centroidY,
        p15: stats.p15,
        p25: stats.p25,
        p50: stats.p50,
        p75: stats.p75,
        p85,
        p90: stats.p90,
        heightDepth: stats.heightDepth,
        meanRaw,
        depthPolarity,
        rawPlateau: rawPlateauMode,
        terrainKind: terrainSupport.terrainKind || (depthPolarity === 'negative' ? 'depression' : ''),
        terrainLocalDelta: localDelta,
        componentContrast,
        fillRatio,
        areaRatio,
        plateauFillPixelCount: plateauAddedPixels,
        score
    };
}

function collectDepthIslandCandidates(fields, options) {
    const localContrast = sanitizeDepthIslandLocalContrast(options && options.localContrast);
    const detailScale = sanitizeDepthIslandDetailScale(options && options.detailScale);
    const diagnostics = options && options.diagnostics;
    const scratch = { mark: new Uint8Array(fields.width * fields.height) };
    const candidates = [];
    function collectFromField(componentField, depthPolarity, terrainHint) {
        const normalizedHint = String(terrainHint || '').trim().toLowerCase();
        const thresholdContrast = depthPolarity === 'negative'
            ? normalizedHint === 'crater'
                ? Math.max(0.001, localContrast * 0.38)
                : localContrast * 0.68
            : localContrast;
        const thresholds = getDepthIslandThresholds(Object.assign({}, fields, { prominence: componentField }), thresholdContrast);
        thresholds.forEach((threshold) => {
            const components = traceDepthIslandThresholdComponents(fields, threshold, localContrast, detailScale, componentField);
            if (diagnostics) {
                diagnostics.thresholdComponentCount += components.length;
                if (depthPolarity === 'negative') diagnostics.negativeThresholdComponentCount += components.length;
                if (depthPolarity === 'negative' && normalizedHint === 'crater') {
                    diagnostics.craterComponentCandidateCount += components.length;
                }
            }
            components.forEach((component) => {
                const candidate = buildDepthIslandCandidate(fields, component.pixels, threshold, Object.assign({}, options, {
                    componentField,
                    depthPolarity,
                    terrainHint: normalizedHint
                }), scratch);
                if (candidate) {
                    if (diagnostics && toNumber(candidate.plateauFillPixelCount, 0) > 0) {
                        diagnostics.plateauFillExpandedCount += 1;
                        diagnostics.plateauFillPixelCount += Math.max(0, Math.round(toNumber(candidate.plateauFillPixelCount, 0)));
                    }
                    if (diagnostics && depthPolarity === 'negative') diagnostics.negativeCandidateCount += 1;
                    if (diagnostics && depthPolarity === 'negative' && normalizedHint === 'crater') {
                        diagnostics.craterComponentAcceptedCount += 1;
                    }
                    candidates.push(candidate);
                }
            });
        });
    }
    function collectRawPlateaus() {
        const thresholds = getDepthRawPlateauThresholds(fields, localContrast);
        thresholds.forEach((threshold) => {
            const components = traceDepthIslandThresholdComponents(fields, threshold, localContrast, detailScale, fields.smooth);
            if (diagnostics) diagnostics.rawPlateauComponentCount += components.length;
            components.forEach((component) => {
                const candidate = buildDepthIslandCandidate(fields, component.pixels, threshold, Object.assign({}, options, {
                    componentField: fields.prominence,
                    depthPolarity: 'positive',
                    terrainHint: 'raw-plateau'
                }), scratch);
                if (candidate) {
                    if (diagnostics) diagnostics.rawPlateauAcceptedCount += 1;
                    candidates.push(candidate);
                }
            });
        });
    }
    collectFromField(fields.prominence, 'positive');
    collectRawPlateaus();
    collectFromField(fields.depression, 'negative');
    if (fields.craterProminence) collectFromField(fields.craterProminence, 'negative', 'crater');
    if (diagnostics && !diagnostics.craterComponentCandidateCount) {
        diagnostics.rejectedNoDepthComponentCount += 1;
    }
    return candidates;
}

function selectDepthIslandCandidates(fields, candidates, maxAreas) {
    const total = fields.width * fields.height;
    const owner = new Uint8Array(total);
    const accepted = [];
    const minNewPixels = Math.max(10, Math.round(total * 0.0002));
    candidates.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return b.pixels.length - a.pixels.length;
    });
    for (let index = 0; index < candidates.length && accepted.length < maxAreas; index += 1) {
        const candidate = candidates[index];
        let overlap = 0;
        candidate.pixels.forEach((pixel) => {
            if (owner[pixel]) overlap += 1;
        });
        if (overlap > 0) {
            const newPixels = candidate.pixels.length - overlap;
            const overlapRatio = overlap / Math.max(1, candidate.pixels.length);
            const supportBase = newPixels >= minNewPixels &&
                newPixels >= candidate.pixels.length * 0.34 &&
                overlapRatio <= 0.58 &&
                candidate.depthPolarity !== 'negative';
            if (!supportBase) continue;
            candidate.overlapSupportBase = true;
        }
        candidate.label = accepted.length;
        accepted.push(candidate);
        candidate.pixels.forEach((pixel) => {
            owner[pixel] = 1;
        });
    }
    return accepted;
}

function getDepthIslandSplitMinimumPixels(fields, component, minAreaScale) {
    const total = Math.max(1, (fields && fields.width || 1) * (fields && fields.height || 1));
    const componentPixels = Array.isArray(component && component.pixels) ? component.pixels.length : 0;
    return Math.max(
        8,
        Math.round(total * 0.00012 * sanitizeDepthIslandMinAreaScale(minAreaScale)),
        Math.round(componentPixels * 0.06)
    );
}

function getDepthIslandSplitModel(fields, component, options) {
    const pixels = Array.isArray(component && component.pixels) ? component.pixels : [];
    if (component && component.depthPolarity === 'negative') return null;
    const localContrast = sanitizeDepthIslandLocalContrast(options && options.localContrast);
    const levels = sanitizeDepthTransferLevels(options && options.levels);
    const minPixels = getDepthIslandSplitMinimumPixels(fields, component, options && options.minAreaScale);
    if (pixels.length < minPixels * 2) return null;
    const values = pixels.map((pixel) => clamp(toNumber(fields && fields.raw && fields.raw[pixel], 0), 0, 1)).sort((a, b) => a - b);
    if (values.length < minPixels * 2) return null;
    function percentile(value) {
        return values[clamp(Math.round((values.length - 1) * clamp(value, 0, 1)), 0, values.length - 1)] || 0;
    }
    let lowCenter = percentile(0.25);
    let highCenter = percentile(0.75);
    if (Math.abs(highCenter - lowCenter) < 0.0001) return null;
    for (let iteration = 0; iteration < 10; iteration += 1) {
        const midpoint = (lowCenter + highCenter) / 2;
        let lowSum = 0;
        let lowCount = 0;
        let highSum = 0;
        let highCount = 0;
        pixels.forEach((pixel) => {
            const value = fields.raw[pixel];
            if (value <= midpoint) {
                lowSum += value;
                lowCount += 1;
            } else {
                highSum += value;
                highCount += 1;
            }
        });
        if (lowCount < minPixels || highCount < minPixels) return null;
        lowCenter = lowSum / lowCount;
        highCenter = highSum / highCount;
        if (lowCenter > highCenter) {
            const swap = lowCenter;
            lowCenter = highCenter;
            highCenter = swap;
        }
    }
    const centerDelta = highCenter - lowCenter;
    const splitThreshold = clamp(Math.max(0.018, localContrast * 0.34), 0.018, 0.06);
    const lowLevel = clamp(Math.round(clamp(lowCenter, 0, 1) * (levels - 1)), 0, levels - 1);
    const highLevel = clamp(Math.round(clamp(highCenter, 0, 1) * (levels - 1)), 0, levels - 1);
    const range = percentile(0.92) - percentile(0.08);
    const surfaceProtected = !!(component && (component.rawPlateau || toNumber(component.plateauFillPixelCount, 0) > Math.max(12, pixels.length * 0.08)));
    const protectedSplitThreshold = surfaceProtected ? clamp(Math.max(0.034, localContrast * 0.78), 0.034, 0.09) : splitThreshold;
    if (centerDelta < protectedSplitThreshold) return null;
    if (range < protectedSplitThreshold * 1.25) return null;
    return {
        threshold: (lowCenter + highCenter) / 2,
        lowCenter,
        highCenter,
        lowLevel,
        highLevel,
        sameSnappedLevel: lowLevel === highLevel,
        centerDelta,
        splitThreshold: protectedSplitThreshold,
        minPixels
    };
}

function traceDepthIslandSplitParts(fields, component, splitModel, options) {
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const maxPoints = clamp(Math.round(toNumber(options && options.maxPoints, 72)), 24, 180);
    const minPixels = Math.max(1, Math.round(toNumber(splitModel && splitModel.minPixels, 10)));
    const bandMap = new Int8Array(total);
    const visited = new Uint8Array(total);
    const mark = new Uint8Array(total);
    const parentPixels = Array.isArray(component && component.pixels) ? component.pixels : [];
    parentPixels.forEach((pixel) => {
        bandMap[pixel] = fields.raw[pixel] <= splitModel.threshold ? 1 : 2;
    });
    let crossBoundaryCount = 0;
    let crossBoundaryDepthSum = 0;
    parentPixels.forEach((pixel) => {
        const x = pixel % width;
        const band = bandMap[pixel];
        const right = x < width - 1 ? pixel + 1 : -1;
        const down = pixel + width;
        if (right >= 0 && bandMap[right] && bandMap[right] !== band) {
            crossBoundaryCount += 1;
            crossBoundaryDepthSum += Math.abs(fields.raw[pixel] - fields.raw[right]);
        }
        if (down < total && bandMap[down] && bandMap[down] !== band) {
            crossBoundaryCount += 1;
            crossBoundaryDepthSum += Math.abs(fields.raw[pixel] - fields.raw[down]);
        }
    });
    const crossBoundaryMean = crossBoundaryDepthSum / Math.max(1, crossBoundaryCount);
    if (!crossBoundaryCount || crossBoundaryMean < splitModel.splitThreshold * 0.72) {
        parentPixels.forEach((pixel) => { bandMap[pixel] = 0; });
        return null;
    }
    const neighborOffsets = [-width, 1, width, -1, -width - 1, -width + 1, width + 1, width - 1];
    const stack = [];
    const parts = [];
    parentPixels.forEach((start) => {
        if (!bandMap[start] || visited[start]) return;
        const band = bandMap[start];
        const pixels = [];
        visited[start] = 1;
        stack.push(start);
        while (stack.length) {
            const pixel = stack.pop();
            pixels.push(pixel);
            const x = pixel % width;
            const y = Math.floor(pixel / width);
            for (let offsetIndex = 0; offsetIndex < neighborOffsets.length; offsetIndex += 1) {
                const neighbor = pixel + neighborOffsets[offsetIndex];
                if (neighbor < 0 || neighbor >= total || visited[neighbor] || bandMap[neighbor] !== band) continue;
                const nx = neighbor % width;
                const ny = Math.floor(neighbor / width);
                if (Math.abs(nx - x) > 1 || Math.abs(ny - y) > 1) continue;
                visited[neighbor] = 1;
                stack.push(neighbor);
            }
        }
        if (pixels.length >= minPixels) {
            parts.push({ band, pixels });
        }
    });
    parentPixels.forEach((pixel) => {
        bandMap[pixel] = 0;
        visited[pixel] = 0;
    });
    if (parts.length < 2) return null;
    parts.sort((a, b) => b.pixels.length - a.pixels.length);
    const lowBandPixels = parts.filter((part) => part.band === 1).reduce((sum, part) => sum + part.pixels.length, 0);
    const highBandPixels = parts.filter((part) => part.band === 2).reduce((sum, part) => sum + part.pixels.length, 0);
    const minorityRatio = Math.min(lowBandPixels, highBandPixels) / Math.max(1, lowBandPixels + highBandPixels);
    if (!splitModel.sameSnappedLevel && minorityRatio > 0.38) return null;
    const keptParts = parts.slice(0, 8);
    const keptPixels = keptParts.reduce((sum, part) => sum + part.pixels.length, 0);
    if (keptPixels < parentPixels.length * 0.52) return null;
    const subregions = [];
    for (let partIndex = 0; partIndex < keptParts.length; partIndex += 1) {
        const part = keptParts[partIndex];
        const bounds = pixelBounds(part.pixels, width);
        const boxWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
        const boxHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
        const fillRatio = part.pixels.length / Math.max(1, boxWidth * boxHeight);
        const aspect = Math.max(boxWidth, boxHeight) / Math.max(1, Math.min(boxWidth, boxHeight));
        if (fillRatio < 0.12 || (fillRatio < 0.24 && aspect > 10)) continue;
        part.pixels.forEach((pixel) => { mark[pixel] = 1; });
        const boundaryRatio = getDepthTransferBoundaryRatio(part.pixels, mark, width, height, 1);
        const polygon = buildBoundaryTracePolygon(part.pixels, mark, width, height, maxPoints);
        part.pixels.forEach((pixel) => { mark[pixel] = 0; });
        if (!polygon || polygon.length < 3 || polygonArea(polygon) <= 0.000001 || (boundaryRatio > 0.94 && fillRatio < 0.28)) continue;
        const stats = getDepthIslandRawStats(fields, part.pixels, bounds);
        let sumProminence = 0;
        part.pixels.forEach((pixel) => {
            sumProminence += fields.prominence[pixel];
        });
        const meanProminence = sumProminence / Math.max(1, part.pixels.length);
        const areaRatio = part.pixels.length / Math.max(1, total);
        subregions.push(Object.assign({}, component, {
            pixels: part.pixels,
            polygon,
            bounds,
            centroidX: stats.centroidX,
            centroidY: stats.centroidY,
            p50: stats.p50,
            p75: stats.p75,
            p85: stats.p85,
            p90: stats.p90,
            heightDepth: stats.heightDepth,
            meanRaw: stats.meanRaw,
            componentContrast: Math.max(toNumber(component && component.componentContrast, 0), meanProminence * 0.85),
            fillRatio,
            areaRatio,
            score: toNumber(component && component.score, 0) * Math.sqrt(part.pixels.length / Math.max(1, parentPixels.length)),
            splitFromIsland: true,
            splitBand: part.band
        }));
    }
    const validBands = new Set(subregions.map((region) => region.splitBand));
    const validPixels = subregions.reduce((sum, region) => sum + region.pixels.length, 0);
    if (subregions.length < 2 || validBands.size < 2 || validPixels < parentPixels.length * 0.42) return null;
    subregions.sort((a, b) => {
        if (a.p85 !== b.p85) return a.p85 - b.p85;
        return b.pixels.length - a.pixels.length;
    });
    return subregions;
}

function splitDepthIslandComponent(fields, component, options, diagnostics, depth) {
    if (!component || !Array.isArray(component.pixels) || depth >= 2) return [component];
    const splitModel = getDepthIslandSplitModel(fields, component, options);
    if (!splitModel) return [component];
    if (diagnostics) diagnostics.intraIslandSplitCandidateCount += 1;
    const parts = traceDepthIslandSplitParts(fields, component, splitModel, options);
    if (!parts || parts.length < 2) {
        if (diagnostics) diagnostics.intraIslandSplitFallbackCount += 1;
        return [component];
    }
    if (diagnostics) diagnostics.intraIslandSplitAcceptedCount += 1;
    const output = [];
    parts.forEach((part) => {
        splitDepthIslandComponent(fields, part, options, diagnostics, depth + 1).forEach((child) => output.push(child));
    });
    return output.length >= 2 && output.length <= 4 ? output : parts;
}

function splitDepthIslandComponents(fields, components, options, diagnostics, maxAreas) {
    const output = [];
    (Array.isArray(components) ? components : []).forEach((component) => {
        splitDepthIslandComponent(fields, component, options, diagnostics, 0).forEach((part) => output.push(part));
    });
    output.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return b.pixels.length - a.pixels.length;
    });
    const limited = output.slice(0, Math.max(1, Math.round(toNumber(maxAreas, output.length || 1))));
    limited.forEach((component, index) => {
        component.label = index;
    });
    return limited;
}

function suppressDepthIslandRavineShelves(fields, components) {
    const source = Array.isArray(components) ? components : [];
    const negative = source.filter((component) => component && component.depthPolarity === 'negative');
    if (!negative.length) return source;
    const median = quantiles(fields.raw, [0.5])[0] || 0;
    return source.filter((component) => {
        if (!component || component.depthPolarity === 'negative') return true;
        if (toNumber(component.meanRaw, component.p85) > median + 0.035) return true;
        const containsRavine = negative.some((ravine) => {
            const a = component.bounds;
            const b = ravine && ravine.bounds;
            if (!a || !b) return false;
            return b.minX >= a.minX - 2 && b.maxX <= a.maxX + 2 &&
                b.minY >= a.minY - 2 && b.maxY <= a.maxY + 2;
        });
        return !containsRavine;
    });
}

function getDepthIslandBoundsGap(a, b) {
    const aBounds = a && a.bounds;
    const bBounds = b && b.bounds;
    if (!aBounds || !bBounds) return Number.POSITIVE_INFINITY;
    const dx = aBounds.maxX < bBounds.minX ? bBounds.minX - aBounds.maxX - 1 : bBounds.maxX < aBounds.minX ? aBounds.minX - bBounds.maxX - 1 : 0;
    const dy = aBounds.maxY < bBounds.minY ? bBounds.minY - aBounds.maxY - 1 : bBounds.maxY < aBounds.minY ? aBounds.minY - bBounds.maxY - 1 : 0;
    return Math.sqrt(Math.max(0, dx) * Math.max(0, dx) + Math.max(0, dy) * Math.max(0, dy));
}

function collectDepthIslandNeighborPairs(fields, components) {
    const width = Math.max(1, fields && fields.width || 1);
    const height = Math.max(1, fields && fields.height || 1);
    const nearRadius = clamp(Math.round(Math.min(width, height) / 95), 2, 8);
    const pairs = [];
    for (let aIndex = 0; aIndex < components.length; aIndex += 1) {
        for (let bIndex = aIndex + 1; bIndex < components.length; bIndex += 1) {
            const a = components[aIndex];
            const b = components[bIndex];
            const gap = getDepthIslandBoundsGap(a, b);
            if (gap <= nearRadius) {
                const dx = toNumber(a.centroidX, 0) - toNumber(b.centroidX, 0);
                const dy = toNumber(a.centroidY, 0) - toNumber(b.centroidY, 0);
                pairs.push({
                    aIndex,
                    bIndex,
                    gap,
                    centroidDistance: Math.sqrt(dx * dx + dy * dy)
                });
            }
        }
    }
    pairs.sort((a, b) => {
        if (a.gap !== b.gap) return a.gap - b.gap;
        return a.centroidDistance - b.centroidDistance;
    });
    return { pairs, nearRadius };
}

function assignDepthIslandAltitudes(fields, components, options, diagnostics) {
    const levels = sanitizeDepthTransferLevels(options && options.levels);
    const localContrast = sanitizeDepthIslandLocalContrast(options && options.localContrast);
    const maxHeightM = Math.max(0.5, Math.abs(toNumber(options && options.maxHeightM, 12)));
    const groundHeightM = toNumber(options && options.groundHeightM, 0);
    const separationThreshold = clamp(Math.max(0.018, localContrast * 0.33), 0.018, 0.055);
    if (diagnostics) {
        diagnostics.sameLevelNeighborPairs = 0;
        diagnostics.altitudeSeparationAdjustedCount = 0;
        diagnostics.localAltitudeSeparationThreshold = Math.round(separationThreshold * 1000) / 1000;
    }
    if (!Array.isArray(components) || !components.length) return;
    components.forEach((component) => {
        const isNegative = component && component.depthPolarity === 'negative';
        const levelIndex = isNegative
            ? clamp(Math.round(clamp(component.componentContrast / Math.max(0.001, localContrast * 3.4), 0.12, 1) * (levels - 1)), 0, levels - 1)
            : clamp(Math.round(clamp(component.p85, 0, 1) * (levels - 1)), 0, levels - 1);
        component.initialLevelIndex = levelIndex;
        component.levelIndex = levelIndex;
        component.heightDepth = isNegative
            ? clamp(toNumber(component.p25, component.p50), 0, 1)
            : clamp(toNumber(component.heightDepth, component.p85), 0, 1);
    });
    const neighborInfo = collectDepthIslandNeighborPairs(fields, components);
    const neighborPairs = neighborInfo.pairs.map((pair) => {
        const a = components[pair.aIndex];
        const b = components[pair.bIndex];
        return Object.assign({}, pair, {
            depthDelta: Math.abs(toNumber(a.heightDepth, a.p85) - toNumber(b.heightDepth, b.p85))
        });
    }).sort((a, b) => b.depthDelta - a.depthDelta);
    neighborPairs.forEach((pair) => {
        const a = components[pair.aIndex];
        const b = components[pair.bIndex];
        if ((a && a.depthPolarity === 'negative') || (b && b.depthPolarity === 'negative')) return;
        if (a.initialLevelIndex === b.initialLevelIndex && diagnostics) diagnostics.sameLevelNeighborPairs += 1;
        if (a.levelIndex !== b.levelIndex || pair.depthDelta < separationThreshold) return;
        const aDepth = toNumber(a.heightDepth, a.p85);
        const bDepth = toNumber(b.heightDepth, b.p85);
        if (Math.abs(aDepth - bDepth) < separationThreshold) return;
        const higher = aDepth >= bDepth ? a : b;
        const lower = higher === a ? b : a;
        if (higher.levelIndex < levels - 1) {
            higher.levelIndex += 1;
        } else if (lower.levelIndex > 0) {
            lower.levelIndex -= 1;
        }
    });
    const byDepth = components.filter((component) => !(component && component.depthPolarity === 'negative')).sort((a, b) => {
        if (a.heightDepth !== b.heightDepth) return a.heightDepth - b.heightDepth;
        return a.p85 - b.p85;
    });
    let minimumLevel = 0;
    byDepth.forEach((component) => {
        component.levelIndex = clamp(Math.round(component.levelIndex), 0, levels - 1);
        if (component.levelIndex < minimumLevel) component.levelIndex = minimumLevel;
        minimumLevel = component.levelIndex;
    });
    let adjustedCount = 0;
    components.forEach((component) => {
        component.levelIndex = clamp(Math.round(component.levelIndex), 0, levels - 1);
        if (component.levelIndex !== component.initialLevelIndex) adjustedCount += 1;
        const span = Math.max(0.5, Math.abs(maxHeightM - groundHeightM));
        const isNegative = component && component.depthPolarity === 'negative';
        component.altitudeM = isNegative
            ? groundHeightM - ((component.levelIndex + 1) / levels) * span
            : groundHeightM + ((component.levelIndex + 1) / levels) * (maxHeightM - groundHeightM);
        component.confidence = clamp(0.48 + component.componentContrast * 2.2 + component.fillRatio * 0.2, 0.25, 0.98);
        const terrainKind = String(component.terrainKind || '').trim().toLowerCase();
        component.source = isNegative
            ? terrainKind === 'crater'
                ? 'faithful-depth-crater'
                : terrainKind === 'depression'
                ? 'faithful-depth-depression'
                : 'faithful-depth-ravine'
            : 'faithful-depth-island';
        const labelBase = isNegative
            ? terrainKind === 'crater'
                ? 'Depth Crater L'
                : terrainKind === 'depression'
                ? 'Depth Depression L'
                : 'Depth Ravine L'
            : 'Depth Island L';
        component.name = labelBase + (component.levelIndex + 1) + ' ' + formatSignedMeters(component.altitudeM - groundHeightM);
    });
    if (diagnostics) {
        diagnostics.altitudeSeparationAdjustedCount = adjustedCount;
    }
}

function buildDepthIslandPreview(fields, acceptedComponents, options, maxDimension) {
    const sourceWidth = fields.width;
    const sourceHeight = fields.height;
    const previewMax = clamp(Math.round(toNumber(maxDimension, 512)), 96, 768);
    const scale = Math.min(1, previewMax / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const localContrastData = new Uint8ClampedArray(width * height * 4);
    const islandsData = new Uint8ClampedArray(width * height * 4);
    const depressionsData = new Uint8ClampedArray(width * height * 4);
    const terrainData = new Uint8ClampedArray(width * height * 4);
    const boundariesData = new Uint8ClampedArray(width * height * 4);
    const labelMap = new Int32Array(sourceWidth * sourceHeight);
    labelMap.fill(-1);
    (Array.isArray(acceptedComponents) ? acceptedComponents : []).forEach((component, index) => {
        component.pixels.forEach((pixel) => { labelMap[pixel] = index; });
    });
    const levels = sanitizeDepthTransferLevels(options && options.depthLevels);
    const localContrast = sanitizeDepthIslandLocalContrast(options && options.localContrast);
    for (let y = 0; y < height; y += 1) {
        const sourceY = Math.min(sourceHeight - 1, Math.max(0, Math.floor(((y + 0.5) * sourceHeight) / height)));
        for (let x = 0; x < width; x += 1) {
            const sourceX = Math.min(sourceWidth - 1, Math.max(0, Math.floor(((x + 0.5) * sourceWidth) / width)));
            const sourceIndex = sourceY * sourceWidth + sourceX;
            const offset = (y * width + x) * 4;
            const rawGray = Math.round(clamp(fields.raw[sourceIndex], 0, 1) * 180 + 28);
            const prominenceRatio = clamp(fields.prominence[sourceIndex] / Math.max(0.001, localContrast * 2.5), 0, 1);
            const localGray = Math.round(prominenceRatio * 255);
            localContrastData[offset] = localGray;
            localContrastData[offset + 1] = Math.round(localGray * 0.92);
            localContrastData[offset + 2] = Math.round(255 - localGray * 0.35);
            localContrastData[offset + 3] = 255;
            const depressionRatio = clamp(fields.depression[sourceIndex] / Math.max(0.001, localContrast * 2.5), 0, 1);
            const depressionGray = Math.round(depressionRatio * 255);
            depressionsData[offset] = Math.round(rawGray * 0.22 + 42 * depressionRatio);
            depressionsData[offset + 1] = Math.round(rawGray * 0.28 + 94 * depressionRatio);
            depressionsData[offset + 2] = Math.round(rawGray * 0.52 + 245 * depressionRatio);
            depressionsData[offset + 3] = 255;
            const label = labelMap[sourceIndex];
            const component = label >= 0 ? acceptedComponents[label] : null;
            if (component) {
                const color = component.depthPolarity === 'negative'
                    ? [89, 122, 232]
                    : getDepthTransferColor(component.levelIndex, levels);
                islandsData[offset] = Math.round(color[0] * 0.78 + rawGray * 0.22);
                islandsData[offset + 1] = Math.round(color[1] * 0.78 + rawGray * 0.22);
                islandsData[offset + 2] = Math.round(color[2] * 0.78 + rawGray * 0.22);
                islandsData[offset + 3] = 255;
                terrainData[offset] = Math.round(color[0] * 0.82 + rawGray * 0.18);
                terrainData[offset + 1] = Math.round(color[1] * 0.82 + rawGray * 0.18);
                terrainData[offset + 2] = Math.round(color[2] * 0.82 + rawGray * 0.18);
                terrainData[offset + 3] = 255;
            } else {
                islandsData[offset] = Math.round(rawGray * 0.52);
                islandsData[offset + 1] = Math.round(rawGray * 0.52);
                islandsData[offset + 2] = Math.round(rawGray * 0.52);
                islandsData[offset + 3] = 255;
                const terrainHint = Math.max(prominenceRatio, depressionRatio);
                terrainData[offset] = Math.round(rawGray * (0.44 + terrainHint * 0.16));
                terrainData[offset + 1] = Math.round(rawGray * (0.44 + terrainHint * 0.18));
                terrainData[offset + 2] = Math.round(rawGray * (0.48 + terrainHint * 0.22));
                terrainData[offset + 3] = 255;
            }
            let boundary = false;
            if (component) {
                if (sourceX <= 0 || sourceX >= sourceWidth - 1 || sourceY <= 0 || sourceY >= sourceHeight - 1 ||
                    labelMap[sourceIndex - 1] !== label ||
                    labelMap[sourceIndex + 1] !== label ||
                    labelMap[sourceIndex - sourceWidth] !== label ||
                    labelMap[sourceIndex + sourceWidth] !== label) {
                    boundary = true;
                }
            }
            boundariesData[offset] = boundary ? 255 : rawGray;
            boundariesData[offset + 1] = boundary ? 68 : rawGray;
            boundariesData[offset + 2] = boundary ? 48 : rawGray;
            boundariesData[offset + 3] = 255;
        }
    }
    return {
        width,
        height,
        sourceWidth,
        sourceHeight,
        format: 'rgba8-depth-islands',
        data: islandsData,
        localContrastData,
        islandsData,
        depressionsData,
        terrainData,
        boundariesData
    };
}

function createDepthSurfaceDiagnostics(localContrast, detailScale, levels, minAreaScale) {
    return {
        thresholdComponentCount: 0,
        candidateCount: 0,
        acceptedAreaCount: 0,
        rejectedTooSmallCount: 0,
        rejectedLowContrastCount: 0,
        rejectedEdgeOnlyCount: 0,
        rejectedTraceFailedCount: 0,
        sameLevelNeighborPairs: 0,
        altitudeSeparationAdjustedCount: 0,
        localAltitudeSeparationThreshold: 0,
        intraIslandSplitCandidateCount: 0,
        intraIslandSplitAcceptedCount: 0,
        intraIslandSplitFallbackCount: 0,
        negativeThresholdComponentCount: 0,
        negativeCandidateCount: 0,
        negativeAcceptedAreaCount: 0,
        ravineAcceptedAreaCount: 0,
        craterAcceptedAreaCount: 0,
        depressionAcceptedAreaCount: 0,
        syntheticCraterDisabled: true,
        craterComponentCandidateCount: 0,
        craterComponentAcceptedCount: 0,
        rejectedNoDepthComponentCount: 0,
        rejectedCraterRingCount: 0,
        rejectedTerrainGradientCount: 0,
        plateauFillExpandedCount: 0,
        plateauFillPixelCount: 0,
        rejectedPositiveBackgroundCount: 0,
        rawPlateauComponentCount: 0,
        rawPlateauAcceptedCount: 0,
        rejectedRawPlateauBackgroundCount: 0,
        surfaceRegionCount: 0,
        surfaceIslandAcceptedCount: 0,
        rejectedSurfaceBackgroundCount: 0,
        rejectedSurfaceEdgeOnlyCount: 0,
        mergedSurfaceCount: 0,
        depthLocalContrast: Math.round(localContrast * 1000) / 1000,
        depthDetailScale: Math.round(detailScale * 100) / 100,
        depthLevels: levels,
        depthMinAreaScale: Math.round(minAreaScale * 100) / 100
    };
}

function findDisjoint(parent, value) {
    let current = value;
    while (parent[current] !== current) {
        parent[current] = parent[parent[current]];
        current = parent[current];
    }
    return current;
}

function unionDisjoint(parent, size, a, b) {
    let rootA = findDisjoint(parent, a);
    let rootB = findDisjoint(parent, b);
    if (rootA === rootB) return rootA;
    if (size[rootA] < size[rootB]) {
        const swap = rootA;
        rootA = rootB;
        rootB = swap;
    }
    parent[rootB] = rootA;
    size[rootA] += size[rootB];
    return rootA;
}

function buildDepthSurfaceSegmentation(fields, options, diagnostics) {
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const localContrast = sanitizeDepthIslandLocalContrast(options && options.localContrast);
    const detailScale = sanitizeDepthIslandDetailScale(options && options.detailScale);
    const labels = new Int32Array(total);
    labels.fill(-1);
    const queue = [];
    const initialRegions = [];
    const neighborOffsets = [-width, 1, width, -1, -width - 1, -width + 1, width + 1, width - 1];
    const sensitiveSurfaceMode = localContrast <= 0.035;
    const detailTension = Math.min(0.12, detailScale * 0.035);
    const stepCut = sensitiveSurfaceMode
        ? clamp(Math.max(0.0016, localContrast * Math.max(0.16, 0.3 - detailTension)), 0.0016, 0.035)
        : clamp(Math.max(0.006, localContrast * (0.36 + detailScale * 0.05)), 0.006, 0.045);
    const barrierGradient = sensitiveSurfaceMode
        ? clamp(Math.max(0.006, localContrast * Math.max(0.26, 0.52 - detailScale * 0.035)), 0.006, 0.07)
        : clamp(Math.max(0.012, localContrast * (0.58 + detailScale * 0.08)), 0.012, 0.085);
    for (let start = 0; start < total; start += 1) {
        if (labels[start] >= 0) continue;
        const label = initialRegions.length;
        const pixels = [];
        labels[start] = label;
        queue.length = 0;
        queue.push(start);
        let queueIndex = 0;
        while (queueIndex < queue.length) {
            const pixel = queue[queueIndex];
            queueIndex += 1;
            pixels.push(pixel);
            const x = pixel % width;
            const y = Math.floor(pixel / width);
            const currentDepth = fields.smooth[pixel];
            for (let offsetIndex = 0; offsetIndex < neighborOffsets.length; offsetIndex += 1) {
                const neighbor = pixel + neighborOffsets[offsetIndex];
                if (neighbor < 0 || neighbor >= total || labels[neighbor] >= 0) continue;
                const nx = neighbor % width;
                const ny = Math.floor(neighbor / width);
                if (Math.abs(nx - x) > 1 || Math.abs(ny - y) > 1) continue;
                const depthDelta = Math.abs(currentDepth - fields.smooth[neighbor]);
                const localGradient = Math.max(fields.gradient[pixel], fields.gradient[neighbor]);
                if (depthDelta > stepCut || (localGradient > barrierGradient && depthDelta > stepCut * 0.45)) continue;
                labels[neighbor] = label;
                queue.push(neighbor);
            }
        }
        initialRegions.push({ label, pixels });
    }
    const regionCount = initialRegions.length;
    const parent = new Int32Array(regionCount);
    const size = new Int32Array(regionCount);
    const sumDepth = new Float64Array(regionCount);
    initialRegions.forEach((region, index) => {
        parent[index] = index;
        size[index] = region.pixels.length;
        let sum = 0;
        region.pixels.forEach((pixel) => { sum += fields.smooth[pixel]; });
        sumDepth[index] = sum;
    });
    const mergeCut = sensitiveSurfaceMode
        ? clamp(Math.max(0.002, localContrast * Math.max(0.16, 0.32 - detailScale * 0.035)), 0.002, 0.055)
        : clamp(Math.max(0.009, localContrast * (0.62 + detailScale * 0.06)), 0.009, 0.07);
    const mergeBarrier = sensitiveSurfaceMode
        ? clamp(Math.max(0.005, localContrast * Math.max(0.24, 0.46 - detailScale * 0.035)), 0.005, 0.08)
        : clamp(Math.max(0.018, localContrast * (0.82 + detailScale * 0.1)), 0.018, 0.11);
    let mergedSurfaceCount = 0;
    for (let pass = 0; pass < 2; pass += 1) {
        for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
                const pixel = y * width + x;
                const label = labels[pixel];
                const right = x < width - 1 ? pixel + 1 : -1;
                const down = y < height - 1 ? pixel + width : -1;
                [right, down].forEach((neighbor) => {
                    if (neighbor < 0) return;
                    const otherLabel = labels[neighbor];
                    if (otherLabel === label) return;
                    const rootA = findDisjoint(parent, label);
                    const rootB = findDisjoint(parent, otherLabel);
                    if (rootA === rootB) return;
                    const meanA = sumDepth[rootA] / Math.max(1, size[rootA]);
                    const meanB = sumDepth[rootB] / Math.max(1, size[rootB]);
                    const meanDelta = Math.abs(meanA - meanB);
                    const stepDelta = Math.abs(fields.smooth[pixel] - fields.smooth[neighbor]);
                    const localGradient = Math.max(fields.gradient[pixel], fields.gradient[neighbor]);
                    if (meanDelta <= mergeCut * 0.25 ||
                            (meanDelta <= mergeCut && (localGradient <= mergeBarrier || stepDelta <= mergeCut * 0.55))) {
                        const beforeA = rootA;
                        const beforeB = rootB;
                        const root = unionDisjoint(parent, size, rootA, rootB);
                        const child = root === beforeA ? beforeB : beforeA;
                        sumDepth[root] += sumDepth[child];
                        sumDepth[child] = 0;
                        mergedSurfaceCount += 1;
                    }
                });
            }
        }
    }
    const rootToLabel = new Map();
    const finalLabels = new Int32Array(total);
    const surfaces = [];
    for (let pixel = 0; pixel < total; pixel += 1) {
        const root = findDisjoint(parent, labels[pixel]);
        let finalLabel = rootToLabel.get(root);
        if (finalLabel === undefined) {
            finalLabel = surfaces.length;
            rootToLabel.set(root, finalLabel);
            surfaces.push({ label: finalLabel, pixels: [] });
        }
        finalLabels[pixel] = finalLabel;
        surfaces[finalLabel].pixels.push(pixel);
    }
    surfaces.forEach((surface) => {
        const bounds = pixelBounds(surface.pixels, width);
        const stats = getDepthIslandRawStats(fields, surface.pixels, bounds);
        const boxWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
        const boxHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
        surface.bounds = bounds;
        surface.boxWidth = boxWidth;
        surface.boxHeight = boxHeight;
        surface.fillRatio = surface.pixels.length / Math.max(1, boxWidth * boxHeight);
        surface.aspect = Math.max(boxWidth, boxHeight) / Math.max(1, Math.min(boxWidth, boxHeight));
        surface.areaRatio = surface.pixels.length / Math.max(1, total);
        surface.p15 = stats.p15;
        surface.p25 = stats.p25;
        surface.p50 = stats.p50;
        surface.p75 = stats.p75;
        surface.p85 = stats.p85;
        surface.p90 = stats.p90;
        surface.meanRaw = stats.meanRaw;
        surface.heightDepth = stats.heightDepth;
        surface.centroidX = stats.centroidX;
        surface.centroidY = stats.centroidY;
        surface.edgeTouchCount = (bounds.minX <= 0 ? 1 : 0) + (bounds.maxX >= width - 1 ? 1 : 0) + (bounds.minY <= 0 ? 1 : 0) + (bounds.maxY >= height - 1 ? 1 : 0);
        surface.neighbors = Object.create(null);
        surface.boundaryCount = 0;
    });
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const pixel = y * width + x;
            const label = finalLabels[pixel];
            const right = x < width - 1 ? pixel + 1 : -1;
            const down = y < height - 1 ? pixel + width : -1;
            [right, down].forEach((neighbor) => {
                if (neighbor < 0) return;
                const otherLabel = finalLabels[neighbor];
                if (otherLabel === label) return;
                const gradient = Math.max(fields.gradient[pixel], fields.gradient[neighbor]);
                const a = surfaces[label];
                const b = surfaces[otherLabel];
                if (!a.neighbors[otherLabel]) a.neighbors[otherLabel] = { label: otherLabel, count: 0, gradientSum: 0 };
                if (!b.neighbors[label]) b.neighbors[label] = { label, count: 0, gradientSum: 0 };
                a.neighbors[otherLabel].count += 1;
                a.neighbors[otherLabel].gradientSum += gradient;
                b.neighbors[label].count += 1;
                b.neighbors[label].gradientSum += gradient;
                a.boundaryCount += 1;
                b.boundaryCount += 1;
            });
        }
    }
    if (diagnostics) {
        diagnostics.surfaceRegionCount = surfaces.length;
        diagnostics.mergedSurfaceCount = mergedSurfaceCount;
    }
    return { labels: finalLabels, surfaces, mergedSurfaceCount };
}

function getSurfaceNeighborDepths(surface, surfaces) {
    return Object.keys(surface && surface.neighbors || {}).map((key) => surfaces[toNumber(key, -1)]).filter(Boolean);
}

function getDepthSurfaceSameDepthContext(surface, surfaces, localContrast) {
    const surfaceList = Array.isArray(surfaces) ? surfaces : [];
    const sensitiveSurfaceMode = localContrast <= 0.035;
    const sameDepthTolerance = sensitiveSurfaceMode
        ? clamp(Math.max(0.0012, localContrast * 0.1), 0.0012, 0.006)
        : clamp(Math.max(0.004, localContrast * 0.18), 0.004, 0.022);
    const strongSameDepthTolerance = sameDepthTolerance * 0.45;
    const lowerGap = Math.max(0.0025, localContrast * 0.05);
    const boundaryCeiling = clamp(Math.max(0.014, localContrast * 0.75), 0.014, 0.11);
    const surfaceLabels = [];
    const lowerByLabel = new Map();
    const visited = new Set();
    const queue = [];
    if (!surface || surface.label === undefined) return { surfaceLabels, lowerNeighbors: [] };
    visited.add(surface.label);
    queue.push(surface.label);
    let queueIndex = 0;
    while (queueIndex < queue.length && surfaceLabels.length < 96) {
        const label = queue[queueIndex];
        queueIndex += 1;
        const current = surfaceList[label];
        if (!current) continue;
        surfaceLabels.push(label);
        Object.keys(current.neighbors || {}).forEach((key) => {
            const neighborLabel = toNumber(key, -1);
            const neighbor = surfaceList[neighborLabel];
            if (!neighbor) return;
            const neighborDepth = toNumber(neighbor.p50, 0);
            const surfaceDepth = toNumber(surface.p50, 0);
            if (neighborDepth < surfaceDepth - lowerGap) {
                lowerByLabel.set(neighbor.label, neighbor);
                return;
            }
            if (visited.has(neighbor.label)) return;
            const edge = current.neighbors[key] || {};
            const boundaryGradient = edge.count ? edge.gradientSum / Math.max(1, edge.count) : 1;
            const depthDelta = Math.abs(neighborDepth - surfaceDepth);
            if (depthDelta <= strongSameDepthTolerance || (depthDelta <= sameDepthTolerance && boundaryGradient <= boundaryCeiling)) {
                visited.add(neighbor.label);
                queue.push(neighbor.label);
            }
        });
    }
    return {
        surfaceLabels,
        lowerNeighbors: Array.from(lowerByLabel.values())
    };
}

function buildDepthSurfaceGroup(fields, surfaces, surfaceLabels) {
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const pixels = [];
    const labels = [];
    (Array.isArray(surfaceLabels) ? surfaceLabels : []).forEach((label) => {
        const surface = Array.isArray(surfaces) ? surfaces[label] : null;
        if (!surface || !Array.isArray(surface.pixels)) return;
        labels.push(label);
        surface.pixels.forEach((pixel) => { pixels.push(pixel); });
    });
    const bounds = pixelBounds(pixels, width);
    const stats = getDepthIslandRawStats(fields, pixels, bounds);
    const boxWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
    const boxHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
    return {
        label: labels.length === 1 ? labels[0] : labels.join(','),
        surfaceGroupLabels: labels,
        pixels,
        bounds,
        boxWidth,
        boxHeight,
        fillRatio: pixels.length / Math.max(1, boxWidth * boxHeight),
        aspect: Math.max(boxWidth, boxHeight) / Math.max(1, Math.min(boxWidth, boxHeight)),
        areaRatio: pixels.length / Math.max(1, total),
        p15: stats.p15,
        p25: stats.p25,
        p50: stats.p50,
        p75: stats.p75,
        p85: stats.p85,
        p90: stats.p90,
        meanRaw: stats.meanRaw,
        heightDepth: stats.heightDepth,
        centroidX: stats.centroidX,
        centroidY: stats.centroidY,
        edgeTouchCount: (bounds.minX <= 0 ? 1 : 0) + (bounds.maxX >= width - 1 ? 1 : 0) + (bounds.minY <= 0 ? 1 : 0) + (bounds.maxY >= height - 1 ? 1 : 0)
    };
}

function countDepthSurfaceBoundaryPixels(pixels, mark, width, height) {
    let boundaryCount = 0;
    (Array.isArray(pixels) ? pixels : []).forEach((pixel) => {
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        if (x <= 0 || x >= width - 1 || y <= 0 || y >= height - 1 ||
            !mark[pixel - 1] ||
            !mark[pixel + 1] ||
            !mark[pixel - width] ||
            !mark[pixel + width]) {
            boundaryCount += 1;
        }
    });
    return boundaryCount;
}

function buildDepthSurfaceCandidates(fields, segmentation, options, diagnostics) {
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const localContrast = sanitizeDepthIslandLocalContrast(options && options.localContrast);
    const minAreaScale = sanitizeDepthIslandMinAreaScale(options && options.minAreaScale);
    const maxPoints = clamp(Math.round(toNumber(options && options.maxPoints, 72)), 24, 180);
    const minPixels = Math.max(10, Math.round(total * 0.00018 * minAreaScale));
    const mark = new Uint8Array(total);
    const candidates = [];
    const rejectedBackground = [];
    const surfaces = Array.isArray(segmentation && segmentation.surfaces) ? segmentation.surfaces : [];
    const processedSurfaceLabels = new Uint8Array(surfaces.length);
    surfaces.forEach((surface) => {
        if (!surface || processedSurfaceLabels[surface.label]) return;
        const context = getDepthSurfaceSameDepthContext(surface, surfaces, localContrast);
        const groupLabels = context.surfaceLabels.length ? context.surfaceLabels : [surface.label];
        groupLabels.forEach((label) => {
            if (label >= 0 && label < processedSurfaceLabels.length) processedSurfaceLabels[label] = 1;
        });
        const surfaceGroup = buildDepthSurfaceGroup(fields, surfaces, groupLabels);
        if (!surfaceGroup.pixels.length || surfaceGroup.pixels.length < minPixels) {
            if (diagnostics) diagnostics.rejectedTooSmallCount += 1;
            return;
        }
        const lowerNeighbors = context.lowerNeighbors.filter((neighbor) => toNumber(neighbor && neighbor.p50, 0) < surfaceGroup.p50 - Math.max(0.0025, localContrast * 0.05));
        if (!lowerNeighbors.length) {
            if (surfaceGroup.edgeTouchCount && (surfaceGroup.edgeTouchCount >= 2 || surfaceGroup.areaRatio > 0.028)) {
                if (diagnostics) diagnostics.rejectedSurfaceBackgroundCount += 1;
                rejectedBackground.push(surfaceGroup);
                return;
            }
            if (diagnostics) diagnostics.rejectedLowContrastCount += 1;
            return;
        }
        const lowerDepths = lowerNeighbors.map((neighbor) => neighbor.p50).sort((a, b) => a - b);
        const background = lowerDepths[Math.floor(lowerDepths.length * 0.55)] || lowerDepths[0] || 0;
        const localDelta = Math.max(surfaceGroup.p50 - background, (surfaceGroup.p75 - background) * 0.72);
        const touchesEdge = surfaceGroup.edgeTouchCount > 0;
        const spansMostMap = surfaceGroup.boxWidth >= width * 0.72 || surfaceGroup.boxHeight >= height * 0.72;
        const edgeBackground = touchesEdge && (
            surfaceGroup.edgeTouchCount >= 2 ||
            (surfaceGroup.areaRatio > 0.16 && localDelta < Math.max(0.024, localContrast * 0.62)) ||
            (surfaceGroup.areaRatio > 0.06 && spansMostMap && localDelta < Math.max(0.026, localContrast * 0.7)) ||
            (surfaceGroup.areaRatio > 0.22 && spansMostMap)
        );
        if (edgeBackground) {
            if (diagnostics) diagnostics.rejectedSurfaceBackgroundCount += 1;
            rejectedBackground.push(surfaceGroup);
            return;
        }
        const sensitiveSurfaceMode = localContrast <= 0.035;
        const broadSurfaceContrastFloor = sensitiveSurfaceMode
            ? Math.max(0.0035, localContrast * 0.18)
            : Math.max(0.018, localContrast * 0.7);
        if (surfaceGroup.areaRatio > 0.34 || (surfaceGroup.areaRatio > 0.18 && localDelta < broadSurfaceContrastFloor)) {
            if (diagnostics) diagnostics.rejectedSurfaceBackgroundCount += 1;
            rejectedBackground.push(surfaceGroup);
            return;
        }
        const sensitiveSurfaceFloor = sensitiveSurfaceMode
            ? Math.max(0.0018, localContrast * 0.11)
            : Math.max(0.0055, localContrast * 0.18);
        const compactSupportedSurface = !touchesEdge &&
            surfaceGroup.areaRatio <= 0.18 &&
            surfaceGroup.fillRatio >= 0.18 &&
            localDelta >= sensitiveSurfaceFloor;
        const weakSurface = localDelta < (compactSupportedSurface ? sensitiveSurfaceFloor : Math.max(0.0055, localContrast * 0.18));
        if (weakSurface) {
            if (diagnostics) diagnostics.rejectedLowContrastCount += 1;
            return;
        }
        surfaceGroup.pixels.forEach((pixel) => { mark[pixel] = 1; });
        const boundaryRatio = getDepthTransferBoundaryRatio(surfaceGroup.pixels, mark, width, height, 1);
        const externalBoundaryRatio = countDepthSurfaceBoundaryPixels(surfaceGroup.pixels, mark, width, height) / Math.max(1, surfaceGroup.pixels.length);
        const minBoxDimension = Math.min(surfaceGroup.boxWidth, surfaceGroup.boxHeight);
        const tinyDepthSliver = minBoxDimension <= 2 && surfaceGroup.aspect > 7 && surfaceGroup.areaRatio < 0.025;
        const edgeOnly = tinyDepthSliver ||
            surfaceGroup.fillRatio < 0.13 ||
            (surfaceGroup.fillRatio < 0.24 && surfaceGroup.aspect > 8) ||
            (externalBoundaryRatio > 0.92 && surfaceGroup.fillRatio < 0.34);
        if (edgeOnly) {
            if (diagnostics) {
                diagnostics.rejectedEdgeOnlyCount += 1;
                diagnostics.rejectedSurfaceEdgeOnlyCount += 1;
            }
            surfaceGroup.pixels.forEach((pixel) => { mark[pixel] = 0; });
            return;
        }
        const polygon = buildBoundaryTracePolygon(surfaceGroup.pixels, mark, width, height, maxPoints);
        surfaceGroup.pixels.forEach((pixel) => { mark[pixel] = 0; });
        if (!polygon || polygon.length < 3 || polygonArea(polygon) <= 0.000001 || (boundaryRatio > 0.94 && surfaceGroup.fillRatio < 0.3)) {
            if (diagnostics) diagnostics.rejectedTraceFailedCount += 1;
            return;
        }
        const score = Math.min(localDelta, localContrast * 3.6) * 6.2 +
            Math.min(1.25, Math.sqrt(surfaceGroup.areaRatio) * 5.6) +
            surfaceGroup.fillRatio * 0.3 -
            (touchesEdge ? 0.34 : 0);
        candidates.push({
            threshold: background,
            pixels: surfaceGroup.pixels,
            polygon,
            bounds: surfaceGroup.bounds,
            centroidX: surfaceGroup.centroidX,
            centroidY: surfaceGroup.centroidY,
            p15: surfaceGroup.p15,
            p25: surfaceGroup.p25,
            p50: surfaceGroup.p50,
            p75: surfaceGroup.p75,
            p85: surfaceGroup.p85,
            p90: surfaceGroup.p90,
            heightDepth: surfaceGroup.heightDepth,
            meanRaw: surfaceGroup.meanRaw,
            depthPolarity: 'positive',
            terrainKind: '',
            terrainLocalDelta: localDelta,
            componentContrast: localDelta,
            fillRatio: surfaceGroup.fillRatio,
            areaRatio: surfaceGroup.areaRatio,
            surfaceSegment: true,
            sourceSurfaceLabel: surface.label,
            surfaceGroupLabels: surfaceGroup.surfaceGroupLabels,
            score
        });
    });
    if (diagnostics) {
        diagnostics.surfaceIslandAcceptedCount = candidates.length;
    }
    return { candidates, rejectedBackground };
}

function collectDepthSurfaceNegativeCandidates(fields, options, diagnostics) {
    const localContrast = sanitizeDepthIslandLocalContrast(options && options.localContrast);
    const detailScale = sanitizeDepthIslandDetailScale(options && options.detailScale);
    const scratch = { mark: new Uint8Array(fields.width * fields.height) };
    const candidates = [];
    function collect(componentField, terrainHint) {
        const normalizedHint = String(terrainHint || '').trim().toLowerCase();
        const thresholdContrast = normalizedHint === 'crater'
            ? Math.max(0.001, localContrast * 0.38)
            : localContrast * 0.68;
        const thresholds = getDepthIslandThresholds(Object.assign({}, fields, { prominence: componentField }), thresholdContrast);
        thresholds.forEach((threshold) => {
            const components = traceDepthIslandThresholdComponents(fields, threshold, localContrast, detailScale, componentField);
            if (diagnostics) {
                diagnostics.negativeThresholdComponentCount += components.length;
                if (normalizedHint === 'crater') diagnostics.craterComponentCandidateCount += components.length;
            }
            components.forEach((component) => {
                const candidate = buildDepthIslandCandidate(fields, component.pixels, threshold, Object.assign({}, options, {
                    componentField,
                    depthPolarity: 'negative',
                    terrainHint: normalizedHint
                }), scratch);
                if (!candidate) return;
                if (diagnostics) {
                    diagnostics.negativeCandidateCount += 1;
                    if (normalizedHint === 'crater') diagnostics.craterComponentAcceptedCount += 1;
                }
                candidates.push(candidate);
            });
        });
    }
    collect(fields.depression, '');
    if (fields.craterProminence) collect(fields.craterProminence, 'crater');
    return candidates;
}

function selectDepthSurfaceNegativeComponents(fields, candidates, positiveComponents, maxCount) {
    const total = fields.width * fields.height;
    const positiveOwner = new Uint8Array(total);
    (Array.isArray(positiveComponents) ? positiveComponents : []).forEach((component) => {
        (Array.isArray(component && component.pixels) ? component.pixels : []).forEach((pixel) => { positiveOwner[pixel] = 1; });
    });
    const owner = new Uint8Array(total);
    const accepted = [];
    (Array.isArray(candidates) ? candidates : []).sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return b.pixels.length - a.pixels.length;
    }).forEach((candidate) => {
        if (accepted.length >= maxCount) return;
        const pixels = Array.isArray(candidate && candidate.pixels) ? candidate.pixels : [];
        let positiveOverlap = 0;
        let negativeOverlap = 0;
        pixels.forEach((pixel) => {
            if (positiveOwner[pixel]) positiveOverlap += 1;
            if (owner[pixel]) negativeOverlap += 1;
        });
        if (negativeOverlap / Math.max(1, pixels.length) > 0.12) return;
        if (positiveOverlap / Math.max(1, pixels.length) > 0.35) return;
        accepted.push(candidate);
        pixels.forEach((pixel) => { owner[pixel] = 1; });
    });
    return accepted;
}

function buildDepthSurfacePreview(fields, segmentation, acceptedComponents, rejectedBackground, options, maxDimension) {
    const sourceWidth = fields.width;
    const sourceHeight = fields.height;
    const previewMax = clamp(Math.round(toNumber(maxDimension, 512)), 96, 768);
    const scale = Math.min(1, previewMax / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const localContrastData = new Uint8ClampedArray(width * height * 4);
    const islandsData = new Uint8ClampedArray(width * height * 4);
    const depressionsData = new Uint8ClampedArray(width * height * 4);
    const terrainData = new Uint8ClampedArray(width * height * 4);
    const boundariesData = new Uint8ClampedArray(width * height * 4);
    const surfacesData = new Uint8ClampedArray(width * height * 4);
    const rejectedBackgroundData = new Uint8ClampedArray(width * height * 4);
    const acceptedMap = new Int32Array(sourceWidth * sourceHeight);
    acceptedMap.fill(-1);
    (Array.isArray(acceptedComponents) ? acceptedComponents : []).forEach((component, index) => {
        (Array.isArray(component && component.pixels) ? component.pixels : []).forEach((pixel) => { acceptedMap[pixel] = index; });
    });
    const rejectedMap = new Uint8Array(sourceWidth * sourceHeight);
    (Array.isArray(rejectedBackground) ? rejectedBackground : []).forEach((surface) => {
        (Array.isArray(surface && surface.pixels) ? surface.pixels : []).forEach((pixel) => { rejectedMap[pixel] = 1; });
    });
    const labels = segmentation && segmentation.labels;
    const levels = sanitizeDepthTransferLevels(options && options.depthLevels);
    const localContrast = sanitizeDepthIslandLocalContrast(options && options.localContrast);
    for (let y = 0; y < height; y += 1) {
        const sourceY = Math.min(sourceHeight - 1, Math.max(0, Math.floor(((y + 0.5) * sourceHeight) / height)));
        for (let x = 0; x < width; x += 1) {
            const sourceX = Math.min(sourceWidth - 1, Math.max(0, Math.floor(((x + 0.5) * sourceWidth) / width)));
            const sourceIndex = sourceY * sourceWidth + sourceX;
            const offset = (y * width + x) * 4;
            const rawGray = Math.round(clamp(fields.raw[sourceIndex], 0, 1) * 180 + 28);
            const prominenceRatio = clamp(fields.prominence[sourceIndex] / Math.max(0.001, localContrast * 2.5), 0, 1);
            const localGray = Math.round(prominenceRatio * 255);
            localContrastData[offset] = localGray;
            localContrastData[offset + 1] = Math.round(localGray * 0.92);
            localContrastData[offset + 2] = Math.round(255 - localGray * 0.35);
            localContrastData[offset + 3] = 255;
            const surfaceLabel = labels ? labels[sourceIndex] : -1;
            const hue = surfaceLabel >= 0 ? (surfaceLabel * 47) % 255 : rawGray;
            surfacesData[offset] = Math.round(rawGray * 0.32 + hue * 0.68);
            surfacesData[offset + 1] = Math.round(rawGray * 0.46 + ((hue * 5) % 255) * 0.54);
            surfacesData[offset + 2] = Math.round(rawGray * 0.52 + ((hue * 11) % 255) * 0.48);
            surfacesData[offset + 3] = 255;
            const depressionRatio = clamp(fields.depression[sourceIndex] / Math.max(0.001, localContrast * 2.5), 0, 1);
            depressionsData[offset] = Math.round(rawGray * 0.22 + 42 * depressionRatio);
            depressionsData[offset + 1] = Math.round(rawGray * 0.28 + 94 * depressionRatio);
            depressionsData[offset + 2] = Math.round(rawGray * 0.52 + 245 * depressionRatio);
            depressionsData[offset + 3] = 255;
            if (rejectedMap[sourceIndex]) {
                rejectedBackgroundData[offset] = 230;
                rejectedBackgroundData[offset + 1] = Math.round(rawGray * 0.42);
                rejectedBackgroundData[offset + 2] = Math.round(rawGray * 0.28);
                rejectedBackgroundData[offset + 3] = 255;
            } else {
                rejectedBackgroundData[offset] = Math.round(rawGray * 0.5);
                rejectedBackgroundData[offset + 1] = Math.round(rawGray * 0.5);
                rejectedBackgroundData[offset + 2] = Math.round(rawGray * 0.5);
                rejectedBackgroundData[offset + 3] = 255;
            }
            const acceptedLabel = acceptedMap[sourceIndex];
            const component = acceptedLabel >= 0 ? acceptedComponents[acceptedLabel] : null;
            if (component) {
                const color = component.depthPolarity === 'negative'
                    ? [89, 122, 232]
                    : getDepthTransferColor(component.levelIndex, levels);
                islandsData[offset] = Math.round(color[0] * 0.78 + rawGray * 0.22);
                islandsData[offset + 1] = Math.round(color[1] * 0.78 + rawGray * 0.22);
                islandsData[offset + 2] = Math.round(color[2] * 0.78 + rawGray * 0.22);
                islandsData[offset + 3] = 255;
                terrainData[offset] = Math.round(color[0] * 0.82 + rawGray * 0.18);
                terrainData[offset + 1] = Math.round(color[1] * 0.82 + rawGray * 0.18);
                terrainData[offset + 2] = Math.round(color[2] * 0.82 + rawGray * 0.18);
                terrainData[offset + 3] = 255;
            } else {
                islandsData[offset] = Math.round(rawGray * 0.52);
                islandsData[offset + 1] = Math.round(rawGray * 0.52);
                islandsData[offset + 2] = Math.round(rawGray * 0.52);
                islandsData[offset + 3] = 255;
                terrainData[offset] = Math.round(rawGray * 0.48);
                terrainData[offset + 1] = Math.round(rawGray * 0.48);
                terrainData[offset + 2] = Math.round(rawGray * 0.52);
                terrainData[offset + 3] = 255;
            }
            let boundary = false;
            if (acceptedLabel >= 0) {
                if (sourceX <= 0 || sourceX >= sourceWidth - 1 || sourceY <= 0 || sourceY >= sourceHeight - 1 ||
                    acceptedMap[sourceIndex - 1] !== acceptedLabel ||
                    acceptedMap[sourceIndex + 1] !== acceptedLabel ||
                    acceptedMap[sourceIndex - sourceWidth] !== acceptedLabel ||
                    acceptedMap[sourceIndex + sourceWidth] !== acceptedLabel) {
                    boundary = true;
                }
            }
            boundariesData[offset] = boundary ? 255 : rawGray;
            boundariesData[offset + 1] = boundary ? 68 : rawGray;
            boundariesData[offset + 2] = boundary ? 48 : rawGray;
            boundariesData[offset + 3] = 255;
        }
    }
    return {
        width,
        height,
        sourceWidth,
        sourceHeight,
        format: 'rgba8-depth-surfaces',
        data: islandsData,
        localContrastData,
        islandsData,
        depressionsData,
        terrainData,
        boundariesData,
        surfacesData,
        rejectedBackgroundData
    };
}

function collectDepthSurfaceAreas(extracted, message) {
    if (!extracted || !extracted.scores || !extracted.width || !extracted.height) {
        return {
            areas: [],
            depthIslandPreview: null,
            depthIslandDiagnostics: createDepthSurfaceDiagnostics(0.08, 1, 5, 1)
        };
    }
    const localContrast = sanitizeDepthIslandLocalContrast(message && message.depthLocalContrast);
    const detailScale = sanitizeDepthIslandDetailScale(message && message.depthDetailScale);
    const levels = sanitizeDepthTransferLevels(message && message.depthLevels);
    const minAreaScale = sanitizeDepthIslandMinAreaScale(message && message.depthMinAreaScale);
    const maxAreas = clamp(Math.round(toNumber(message && message.maxAreas, 72)), 1, 128);
    const maxPoints = clamp(Math.round(toNumber(message && message.maxPointsPerArea, 72)), 24, 180);
    const maxHeightM = Math.max(0.5, Math.abs(toNumber(message && message.maxHeightM, 12)));
    const groundHeightM = toNumber(message && message.groundHeightM, 0);
    const fields = buildDepthIslandFields(extracted, detailScale);
    const diagnostics = createDepthSurfaceDiagnostics(localContrast, detailScale, levels, minAreaScale);
    const segmentation = buildDepthSurfaceSegmentation(fields, {
        localContrast,
        detailScale
    }, diagnostics);
    const surfaceResult = buildDepthSurfaceCandidates(fields, segmentation, {
        localContrast,
        minAreaScale,
        maxPoints
    }, diagnostics);
    diagnostics.candidateCount = surfaceResult.candidates.length;
    const positiveComponents = selectDepthIslandCandidates(fields, surfaceResult.candidates, maxAreas);
    const negativeCandidates = collectDepthSurfaceNegativeCandidates(fields, {
        localContrast,
        detailScale,
        minAreaScale,
        maxPoints,
        diagnostics
    }, diagnostics);
    const negativeLimit = Math.max(0, Math.min(16, maxAreas - positiveComponents.length, Math.round(maxAreas * 0.25)));
    const negativeComponents = negativeLimit > 0
        ? selectDepthSurfaceNegativeComponents(fields, negativeCandidates, positiveComponents, negativeLimit)
        : [];
    let finalComponents = positiveComponents.concat(negativeComponents);
    finalComponents.forEach((component, index) => { component.label = index; });
    assignDepthIslandAltitudes(fields, finalComponents, {
        levels,
        localContrast,
        maxHeightM,
        groundHeightM
    }, diagnostics);
    diagnostics.acceptedAreaCount = finalComponents.length;
    diagnostics.surfaceIslandAcceptedCount = positiveComponents.length;
    diagnostics.negativeAcceptedAreaCount = negativeComponents.length;
    diagnostics.ravineAcceptedAreaCount = negativeComponents.filter((component) => String(component && component.terrainKind || '').toLowerCase() === 'ravine').length;
    diagnostics.craterAcceptedAreaCount = negativeComponents.filter((component) => String(component && component.terrainKind || '').toLowerCase() === 'crater').length;
    diagnostics.depressionAcceptedAreaCount = negativeComponents.filter((component) => String(component && component.terrainKind || '').toLowerCase() === 'depression').length;
    finalComponents.sort((a, b) => {
        const polarityA = a && a.depthPolarity === 'negative' ? 1 : 0;
        const polarityB = b && b.depthPolarity === 'negative' ? 1 : 0;
        if (polarityA !== polarityB) return polarityA - polarityB;
        if (b.levelIndex !== a.levelIndex) return b.levelIndex - a.levelIndex;
        return b.pixels.length - a.pixels.length;
    });
    const areas = finalComponents.map((component) => ({
        points: component.polygon,
        altitudeM: component.altitudeM,
        confidence: Math.round(component.confidence * 1000) / 1000,
        source: component.source,
        label: component.name
    }));
    const preview = (message && message.debugDepthIslandPreview) || (message && message.debugDepthTransferPreview) || (message && message.debugDepthPreview)
        ? buildDepthSurfacePreview(fields, segmentation, finalComponents, surfaceResult.rejectedBackground, {
            depthLevels: levels,
            localContrast
        }, 512)
        : null;
    return {
        areas,
        depthIslandPreview: preview,
        depthIslandDiagnostics: diagnostics
    };
}

function collectDepthIslandAreas(extracted, message) {
    if (!extracted || !extracted.scores || !extracted.width || !extracted.height) {
        return {
            areas: [],
            depthIslandPreview: null,
            depthIslandDiagnostics: {
                thresholdComponentCount: 0,
                candidateCount: 0,
                acceptedAreaCount: 0,
                rejectedTooSmallCount: 0,
                rejectedLowContrastCount: 0,
                rejectedEdgeOnlyCount: 0,
                rejectedTraceFailedCount: 0,
                ravineAcceptedAreaCount: 0,
                craterAcceptedAreaCount: 0,
                depressionAcceptedAreaCount: 0,
                syntheticCraterDisabled: true,
                craterComponentCandidateCount: 0,
                craterComponentAcceptedCount: 0,
                rejectedNoDepthComponentCount: 0,
                rejectedCraterRingCount: 0,
                rejectedTerrainGradientCount: 0,
                plateauFillExpandedCount: 0,
                plateauFillPixelCount: 0,
                rejectedPositiveBackgroundCount: 0,
                rawPlateauComponentCount: 0,
                rawPlateauAcceptedCount: 0,
                rejectedRawPlateauBackgroundCount: 0
            }
        };
    }
    const localContrast = sanitizeDepthIslandLocalContrast(message && message.depthLocalContrast);
    const detailScale = sanitizeDepthIslandDetailScale(message && message.depthDetailScale);
    const levels = sanitizeDepthTransferLevels(message && message.depthLevels);
    const minAreaScale = sanitizeDepthIslandMinAreaScale(message && message.depthMinAreaScale);
    const maxAreas = clamp(Math.round(toNumber(message && message.maxAreas, 72)), 1, 128);
    const maxPoints = clamp(Math.round(toNumber(message && message.maxPointsPerArea, 72)), 24, 180);
    const maxHeightM = Math.max(0.5, Math.abs(toNumber(message && message.maxHeightM, 12)));
    const groundHeightM = toNumber(message && message.groundHeightM, 0);
    const fields = buildDepthIslandFields(extracted, detailScale);
    const diagnostics = {
        thresholdComponentCount: 0,
        candidateCount: 0,
        acceptedAreaCount: 0,
        rejectedTooSmallCount: 0,
        rejectedLowContrastCount: 0,
        rejectedEdgeOnlyCount: 0,
        rejectedTraceFailedCount: 0,
        sameLevelNeighborPairs: 0,
        altitudeSeparationAdjustedCount: 0,
        localAltitudeSeparationThreshold: 0,
        intraIslandSplitCandidateCount: 0,
        intraIslandSplitAcceptedCount: 0,
        intraIslandSplitFallbackCount: 0,
        negativeThresholdComponentCount: 0,
        negativeCandidateCount: 0,
        negativeAcceptedAreaCount: 0,
        ravineAcceptedAreaCount: 0,
        craterAcceptedAreaCount: 0,
        depressionAcceptedAreaCount: 0,
        syntheticCraterDisabled: true,
        craterComponentCandidateCount: 0,
        craterComponentAcceptedCount: 0,
        rejectedNoDepthComponentCount: 0,
        rejectedCraterRingCount: 0,
        rejectedTerrainGradientCount: 0,
        plateauFillExpandedCount: 0,
        plateauFillPixelCount: 0,
        rejectedPositiveBackgroundCount: 0,
        rawPlateauComponentCount: 0,
        rawPlateauAcceptedCount: 0,
        rejectedRawPlateauBackgroundCount: 0,
        depthLocalContrast: Math.round(localContrast * 1000) / 1000,
        depthDetailScale: Math.round(detailScale * 100) / 100,
        depthLevels: levels,
        depthMinAreaScale: Math.round(minAreaScale * 100) / 100
    };
    const candidates = collectDepthIslandCandidates(fields, {
        localContrast,
        detailScale,
        minAreaScale,
        maxPoints,
        diagnostics
    });
    diagnostics.candidateCount = candidates.length;
    const accepted = selectDepthIslandCandidates(fields, candidates, maxAreas);
    let finalComponents = splitDepthIslandComponents(fields, accepted, {
        localContrast,
        levels,
        minAreaScale,
        maxPoints
    }, diagnostics, maxAreas);
    finalComponents = suppressDepthIslandRavineShelves(fields, finalComponents);
    finalComponents.forEach((component, index) => {
        component.label = index;
    });
    diagnostics.acceptedAreaCount = finalComponents.length;
    diagnostics.negativeAcceptedAreaCount = finalComponents.filter((component) => component && component.depthPolarity === 'negative').length;
    diagnostics.ravineAcceptedAreaCount = finalComponents.filter((component) => component && component.depthPolarity === 'negative' && String(component.terrainKind || '').toLowerCase() === 'ravine').length;
    diagnostics.craterAcceptedAreaCount = finalComponents.filter((component) => component && component.depthPolarity === 'negative' && String(component.terrainKind || '').toLowerCase() === 'crater').length;
    diagnostics.depressionAcceptedAreaCount = finalComponents.filter((component) => component && component.depthPolarity === 'negative' && String(component.terrainKind || '').toLowerCase() === 'depression').length;
    assignDepthIslandAltitudes(fields, finalComponents, {
        levels,
        localContrast,
        maxHeightM,
        groundHeightM
    }, diagnostics);
    finalComponents.forEach((component) => {
        const levelIndex = clamp(Math.round(component.levelIndex), 0, levels - 1);
        component.levelIndex = levelIndex;
    });
    finalComponents.sort((a, b) => {
        if (b.levelIndex !== a.levelIndex) return b.levelIndex - a.levelIndex;
        return b.pixels.length - a.pixels.length;
    });
    const areas = finalComponents.map((component) => ({
        points: component.polygon,
        altitudeM: component.altitudeM,
        confidence: Math.round(component.confidence * 1000) / 1000,
        source: component.source,
        label: component.name
    }));
    const preview = (message && message.debugDepthIslandPreview) || (message && message.debugDepthTransferPreview) || (message && message.debugDepthPreview)
        ? buildDepthIslandPreview(fields, finalComponents, {
            depthLevels: levels,
            localContrast
        }, 512)
        : null;
    return {
        areas,
        depthIslandPreview: preview,
        depthIslandDiagnostics: diagnostics
    };
}

function buildDepthIslandResult(extracted, message, context) {
    const startedAt = context && context.startedAt || nowMs();
    const segmentStartedAt = nowMs();
    const islands = collectDepthSurfaceAreas(extracted, message);
    const finishedAt = nowMs();
    const rawDepthMap = context && context.rawDepthMap || buildRawDepthMap(extracted);
    const rawDepthPreview = buildRawDepthPreview(extracted, 512);
    const areas = Array.isArray(islands && islands.areas) ? islands.areas : [];
    const analysisSize = context && context.analysisSize || {
        inputWidth: Math.max(0, Math.round(toNumber(message && message.inputWidth, 0))),
        inputHeight: Math.max(0, Math.round(toNumber(message && message.inputHeight, 0))),
        depthWidth: Math.max(0, Math.round(toNumber(extracted && extracted.width, 0))),
        depthHeight: Math.max(0, Math.round(toNumber(extracted && extracted.height, 0))),
        analysisMaxDimension: Math.max(0, Math.round(toNumber(message && message.analysisMaxDimension, 0)))
    };
    return {
        backend: context && context.backend || 'browser-local-depth-surfaces-v1',
        model: context && context.model || 'cached-raw-depth-surfaces',
        width: extracted.width,
        height: extracted.height,
        heightAreas: areas,
        rawDepthPreview,
        rawDepthMap,
        depthIslandPreview: islands.depthIslandPreview || null,
        depthIslandDiagnostics: islands.depthIslandDiagnostics || null,
        depthTerrainPreview: islands.depthIslandPreview || null,
        depthTerrainDiagnostics: islands.depthIslandDiagnostics || null,
        depthModelUsed: context && context.depthModelUsed || '',
        depthBackendUsed: context && context.depthBackendUsed || '',
        depthFallbackChain: context && context.depthFallbackChain || [],
        analysisSize,
        timings: {
            totalMs: Math.round(finishedAt - startedAt),
            readPixelsMs: Math.max(0, Math.round(toNumber(context && context.readPixelsMs, 0))),
            modelMs: Math.max(0, Math.round(toNumber(context && context.modelMs, 0))),
            detectorMs: 0,
            samMs: 0,
            sam2Ms: 0,
            edgeSnapMs: 0,
            segmentMs: Math.round(finishedAt - segmentStartedAt)
        },
        diagnostics: {
            qualityMode: sanitizeQualityMode(message && message.qualityMode),
            edgePrecision: sanitizeEdgePrecision(message && message.edgePrecision),
            analysisMaxDimension: Math.max(0, Math.round(toNumber(message && message.analysisMaxDimension, 0))),
            depthModel: context && context.depthModelUsed || '',
            depthModelUsed: context && context.depthModelUsed || '',
            depthBackendUsed: context && context.depthBackendUsed || '',
            depthFallbackChain: context && context.depthFallbackChain || [],
            depthFallbackOccurred: !!(context && context.depthFallbackOccurred),
            analysisSize,
            shadowNeutralizationDisabled: true,
            faithfulDepthExtractor: 'depth-surfaces-v1',
            faithfulDepthAreas: areas.length,
            depthIslandDiagnostics: islands.depthIslandDiagnostics || null,
            depthTerrainDiagnostics: islands.depthIslandDiagnostics || null,
            tileCount: 0,
            recallCandidates: 0,
            detectorCandidates: 0,
            detectorAccepted: 0,
            samAccepted: 0,
            samRejected: 0,
            fallbackAccepted: 0,
            edgeGraphAccepted: 0,
            suppressedGround: 0,
            detectorTileFailures: 0,
            perspectiveEnabled: false,
            perspectiveStrength: 0,
            perspectiveSamples: 0
        },
        warnings: areas.length ? [] : ['Faithful Depth found no usable surface height areas.']
    };
}

function generateDepthIslandDraftFromRawMap(message, startedAt) {
    const extracted = extractDepthScoresFromRawDepthMap(message && message.rawDepthMap);
    return buildDepthIslandResult(extracted, Object.assign({}, message || {}, {
        qualityMode: 'faithful'
    }), {
        startedAt,
        rawDepthMap: buildRawDepthMap(extracted),
        backend: 'browser-local-depth-surfaces-v1',
        model: 'cached-raw-depth-surfaces',
        analysisSize: message && message.analysisSize || null
    });
}

function sanitizeDepthRegionStrictness(value) {
    return clamp(toNumber(value, 1), 0.5, 1.8);
}

function sanitizeDepthRegionMinAreaScale(value) {
    return clamp(toNumber(value, 1), 0.5, 3);
}

function buildDepthRegionFields(extracted, strictness) {
    const width = Math.max(1, Math.round(toNumber(extracted && extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted && extracted.height, 1)));
    const total = width * height;
    const raw = new Float32Array(total);
    const source = extracted && extracted.scores;
    for (let index = 0; index < total; index += 1) {
        raw[index] = clamp(toNumber(source && source[index], 0), 0, 1);
    }
    const smooth = boxBlurFloat(raw, width, height, strictness >= 1.45 ? 1 : 2);
    const broadRadius = clamp(Math.round(Math.min(width, height) / (strictness <= 0.75 ? 14 : 18)), 5, 24);
    const broad = boxBlurFloat(smooth, width, height, broadRadius);
    const localRise = new Float32Array(total);
    const gradient = new Float32Array(total);
    const score = new Float32Array(total);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const index = y * width + x;
            const left = smooth[y * width + Math.max(0, x - 1)];
            const right = smooth[y * width + Math.min(width - 1, x + 1)];
            const up = smooth[Math.max(0, y - 1) * width + x];
            const down = smooth[Math.min(height - 1, y + 1) * width + x];
            const dx = Math.abs(right - left);
            const dy = Math.abs(down - up);
            gradient[index] = Math.sqrt(dx * dx + dy * dy);
            localRise[index] = Math.max(0, smooth[index] - broad[index]);
        }
    }
    normalizeScores(localRise);
    normalizeScores(gradient);
    for (let index = 0; index < total; index += 1) {
        const plateau = smooth[index] * 0.76 + localRise[index] * (0.36 + (1.15 - strictness) * 0.08);
        score[index] = plateau - gradient[index] * (0.08 + strictness * 0.035);
    }
    normalizeScores(score);
    return { raw, smooth, broad, localRise, gradient, score, width, height };
}

function isDepthRegionLocalPeak(score, gradient, width, height, x, y, threshold, seedGradientMax) {
    const index = y * width + x;
    const value = score[index];
    if (value < threshold || gradient[index] > seedGradientMax) return false;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy += 1) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(width - 1, x + 1); xx += 1) {
            if (xx === x && yy === y) continue;
            if (score[yy * width + xx] > value + 0.003) return false;
        }
    }
    return true;
}

function findDepthRegionSeeds(fields, options) {
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const strictness = sanitizeDepthRegionStrictness(options && options.strictness);
    const maxAreas = Math.max(1, Math.round(toNumber(options && options.maxAreas, 64)));
    const scoreQuantiles = quantiles(fields.score, [0.48, 0.62, 0.74, 0.84, 0.9, 0.95]);
    const rawQuantiles = quantiles(fields.raw, [0.42, 0.55, 0.68, 0.78]);
    const seedFloor = clamp(Math.max(scoreQuantiles[2] || 0, 0.26 + strictness * 0.08), 0.18, 0.9);
    const rawFloor = clamp(Math.max((rawQuantiles[0] || 0) + 0.015, 0.05), 0.02, 0.78);
    const seedGradientMax = clamp(0.82 - strictness * 0.09, 0.54, 0.86);
    const candidates = [];
    for (let y = 1; y < height - 1; y += 1) {
        for (let x = 1; x < width - 1; x += 1) {
            const index = y * width + x;
            if (fields.raw[index] < rawFloor) continue;
            if (!isDepthRegionLocalPeak(fields.score, fields.gradient, width, height, x, y, seedFloor, seedGradientMax)) continue;
            candidates.push({
                index,
                x,
                y,
                score: fields.score[index] + fields.localRise[index] * 0.12 + fields.raw[index] * 0.08
            });
        }
    }
    candidates.sort((a, b) => b.score - a.score);
    const seeds = [];
    const suppressed = new Uint8Array(total);
    const radius = clamp(Math.round(Math.min(width, height) / 120), 3, 10);
    const maxSeeds = clamp(Math.round(maxAreas * 9), maxAreas, 768);
    for (let index = 0; index < candidates.length && seeds.length < maxSeeds; index += 1) {
        const candidate = candidates[index];
        if (suppressed[candidate.index]) continue;
        seeds.push(candidate);
        for (let y = Math.max(0, candidate.y - radius); y <= Math.min(height - 1, candidate.y + radius); y += 1) {
            for (let x = Math.max(0, candidate.x - radius); x <= Math.min(width - 1, candidate.x + radius); x += 1) {
                const dx = x - candidate.x;
                const dy = y - candidate.y;
                if (dx * dx + dy * dy <= radius * radius) suppressed[y * width + x] = 1;
            }
        }
    }
    return {
        seeds,
        seedFloor,
        rawFloor,
        seedGradientMax,
        scoreQuantiles,
        rawQuantiles
    };
}

function growDepthRegionsFromSeeds(fields, seedInfo, options) {
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const strictness = sanitizeDepthRegionStrictness(options && options.strictness);
    const seeds = Array.isArray(seedInfo && seedInfo.seeds) ? seedInfo.seeds : [];
    const labels = new Int32Array(total);
    labels.fill(-1);
    if (!seeds.length) return { labels, labelCount: 0, acceptedMask: new Uint8Array(total), assignedCount: 0 };
    const scoreQuantiles = quantiles(fields.score, [0.35, 0.48, 0.58, 0.68]);
    const localQuantiles = quantiles(fields.localRise, [0.55, 0.68, 0.78]);
    const rawQuantiles = seedInfo.rawQuantiles || quantiles(fields.raw, [0.42, 0.55, 0.68]);
    const growScoreFloor = clamp(Math.min(seedInfo.seedFloor - 0.22, scoreQuantiles[1] || 0.18) + (strictness - 1) * 0.04, 0.08, 0.72);
    const rawFloor = clamp(Math.min(seedInfo.rawFloor, (rawQuantiles[0] || 0) + 0.02), 0.015, 0.78);
    const localRiseFloor = clamp((localQuantiles[0] || 0.04) * (0.42 + strictness * 0.08), 0.006, 0.32);
    const barrierCut = clamp(0.78 - strictness * 0.08, 0.55, 0.86);
    const depthStepCut = clamp(0.18 - (strictness - 1) * 0.035, 0.085, 0.24);
    const acceptedMask = new Uint8Array(total);
    for (let index = 0; index < total; index += 1) {
        const accepted =
            (fields.score[index] >= growScoreFloor && fields.raw[index] >= rawFloor) ||
            (fields.localRise[index] >= localRiseFloor && fields.raw[index] >= rawFloor + 0.012);
        if (accepted) acceptedMask[index] = 1;
    }
    const buckets = Array.from({ length: 256 }, () => []);
    seeds.forEach((seed, label) => {
        if (!seed || seed.index < 0 || seed.index >= total) return;
        labels[seed.index] = label;
        acceptedMask[seed.index] = 1;
        const bucket = clamp(Math.round(fields.score[seed.index] * 255), 0, 255);
        buckets[bucket].push(seed.index);
    });
    let assignedCount = seeds.length;
    const neighborOffsets = [-width, 1, width, -1, -width - 1, -width + 1, width + 1, width - 1];
    for (let bucket = 255; bucket >= 0; bucket -= 1) {
        const queue = buckets[bucket];
        while (queue.length) {
            const pixel = queue.pop();
            const label = labels[pixel];
            if (label < 0) continue;
            const x = pixel % width;
            const y = Math.floor(pixel / width);
            for (let offsetIndex = 0; offsetIndex < neighborOffsets.length; offsetIndex += 1) {
                const neighbor = pixel + neighborOffsets[offsetIndex];
                if (neighbor < 0 || neighbor >= total || labels[neighbor] >= 0 || !acceptedMask[neighbor]) continue;
                const nx = neighbor % width;
                const ny = Math.floor(neighbor / width);
                if (Math.abs(nx - x) > 1 || Math.abs(ny - y) > 1) continue;
                const depthDelta = Math.abs(fields.raw[pixel] - fields.raw[neighbor]);
                const crossingBarrier = fields.gradient[neighbor] >= barrierCut && depthDelta >= depthStepCut;
                if (crossingBarrier) continue;
                labels[neighbor] = label;
                assignedCount += 1;
                const priority = clamp(fields.score[neighbor] - fields.gradient[neighbor] * 0.08, 0, 1);
                const nextBucket = Math.min(bucket, clamp(Math.round(priority * 255), 0, 255));
                buckets[nextBucket].push(neighbor);
            }
        }
    }
    return { labels, labelCount: seeds.length, acceptedMask, assignedCount };
}

function mergeWeakDepthRegionBoundaries(labels, labelCount, fields, strictness) {
    if (!labels || labelCount <= 1) return labelCount;
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const parent = new Int32Array(labelCount);
    const counts = new Int32Array(labelCount);
    const sums = new Float64Array(labelCount);
    for (let label = 0; label < labelCount; label += 1) parent[label] = label;
    for (let index = 0; index < total; index += 1) {
        const label = labels[index];
        if (label >= 0 && label < labelCount) {
            counts[label] += 1;
            sums[label] += fields.raw[index];
        }
    }
    function find(label) {
        let root = label;
        while (parent[root] !== root) root = parent[root];
        while (parent[label] !== label) {
            const next = parent[label];
            parent[label] = root;
            label = next;
        }
        return root;
    }
    function unite(a, b) {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[rb] = ra;
    }
    const edges = {};
    function addEdge(a, b, index, neighbor) {
        if (a < 0 || b < 0 || a === b || a >= labelCount || b >= labelCount) return;
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const key = lo + ':' + hi;
        if (!edges[key]) edges[key] = { a: lo, b: hi, count: 0, gradient: 0, delta: 0 };
        edges[key].count += 1;
        edges[key].gradient += (fields.gradient[index] + fields.gradient[neighbor]) * 0.5;
        edges[key].delta += Math.abs(fields.smooth[index] - fields.smooth[neighbor]);
    }
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const index = y * width + x;
            const label = labels[index];
            if (x < width - 1) addEdge(label, labels[index + 1], index, index + 1);
            if (y < height - 1) addEdge(label, labels[index + width], index, index + width);
        }
    }
    const mergeGradientCut = clamp(0.4 - (strictness - 1) * 0.07, 0.27, 0.5);
    const mergeDeltaCut = clamp(0.16 - (strictness - 1) * 0.035, 0.09, 0.24);
    Object.keys(edges).forEach((key) => {
        const edge = edges[key];
        if (!edge || edge.count < 2) return;
        const aMean = counts[edge.a] ? sums[edge.a] / counts[edge.a] : 0;
        const bMean = counts[edge.b] ? sums[edge.b] / counts[edge.b] : 0;
        const avgGradient = edge.gradient / edge.count;
        const avgDelta = edge.delta / edge.count;
        const meanDelta = Math.abs(aMean - bMean);
        if (avgGradient <= mergeGradientCut && avgDelta <= mergeDeltaCut && meanDelta <= mergeDeltaCut * 1.35) {
            unite(edge.a, edge.b);
        }
    });
    const remap = new Int32Array(labelCount);
    remap.fill(-1);
    let nextLabel = 0;
    for (let index = 0; index < total; index += 1) {
        const label = labels[index];
        if (label < 0 || label >= labelCount) continue;
        const root = find(label);
        if (remap[root] < 0) {
            remap[root] = nextLabel;
            nextLabel += 1;
        }
        labels[index] = remap[root];
    }
    return nextLabel;
}

function getDepthRegionBackgroundMedian(fields, labels, label, bounds) {
    const width = fields.width;
    const height = fields.height;
    const samples = [];
    const pad = clamp(Math.round(Math.min(width, height) / 80), 3, 12);
    const minX = Math.max(0, bounds.minX - pad);
    const maxX = Math.min(width - 1, bounds.maxX + pad);
    const minY = Math.max(0, bounds.minY - pad);
    const maxY = Math.min(height - 1, bounds.maxY + pad);
    for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
            if (x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY) continue;
            const index = y * width + x;
            if (labels[index] === label) continue;
            samples.push(fields.raw[index]);
        }
    }
    if (!samples.length) return 0;
    samples.sort((a, b) => a - b);
    return samples[Math.floor(samples.length * 0.5)] || 0;
}

function getDepthRegionBoundaryRatio(pixels, labels, width, height, label) {
    if (!Array.isArray(pixels) || !pixels.length) return 1;
    let boundary = 0;
    pixels.forEach((pixel) => {
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        if (x <= 0 || x >= width - 1 || y <= 0 || y >= height - 1 ||
            labels[pixel - 1] !== label ||
            labels[pixel + 1] !== label ||
            labels[pixel - width] !== label ||
            labels[pixel + width] !== label) {
            boundary += 1;
        }
    });
    return boundary / Math.max(1, pixels.length);
}

function getDepthRegionColor(label) {
    const palette = [
        [43, 160, 230],
        [241, 130, 52],
        [91, 188, 113],
        [206, 92, 178],
        [236, 190, 65],
        [101, 120, 235],
        [44, 190, 181],
        [228, 92, 101]
    ];
    return palette[Math.abs(Math.round(label)) % palette.length];
}

function buildDepthRegionPreview(fields, labels, regions, seeds, maxDimension) {
    const sourceWidth = fields.width;
    const sourceHeight = fields.height;
    const previewMax = clamp(Math.round(toNumber(maxDimension, 512)), 96, 768);
    const scale = Math.min(1, previewMax / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const segmentsData = new Uint8ClampedArray(width * height * 4);
    const boundariesData = new Uint8ClampedArray(width * height * 4);
    const seedsData = new Uint8ClampedArray(width * height * 4);
    const accepted = {};
    (Array.isArray(regions) ? regions : []).forEach((region) => {
        accepted[region.label] = true;
    });
    const seedMarks = new Uint8Array(sourceWidth * sourceHeight);
    const seedRadius = clamp(Math.round(Math.max(sourceWidth / width, sourceHeight / height) * 1.7), 1, 6);
    (Array.isArray(seeds) ? seeds : []).forEach((seed) => {
        if (!seed) return;
        for (let y = Math.max(0, seed.y - seedRadius); y <= Math.min(sourceHeight - 1, seed.y + seedRadius); y += 1) {
            for (let x = Math.max(0, seed.x - seedRadius); x <= Math.min(sourceWidth - 1, seed.x + seedRadius); x += 1) {
                const dx = x - seed.x;
                const dy = y - seed.y;
                if (dx * dx + dy * dy <= seedRadius * seedRadius) seedMarks[y * sourceWidth + x] = 1;
            }
        }
    });
    for (let y = 0; y < height; y += 1) {
        const sourceY = Math.min(sourceHeight - 1, Math.max(0, Math.floor(((y + 0.5) * sourceHeight) / height)));
        for (let x = 0; x < width; x += 1) {
            const sourceX = Math.min(sourceWidth - 1, Math.max(0, Math.floor(((x + 0.5) * sourceWidth) / width)));
            const sourceIndex = sourceY * sourceWidth + sourceX;
            const offset = (y * width + x) * 4;
            const raw = clamp(fields.raw[sourceIndex], 0, 1);
            const gray = Math.round(raw * 180 + 28);
            const label = labels && labels[sourceIndex];
            const isAccepted = label >= 0 && accepted[label];
            if (isAccepted) {
                const color = getDepthRegionColor(label);
                segmentsData[offset] = Math.round(color[0] * 0.78 + gray * 0.22);
                segmentsData[offset + 1] = Math.round(color[1] * 0.78 + gray * 0.22);
                segmentsData[offset + 2] = Math.round(color[2] * 0.78 + gray * 0.22);
                segmentsData[offset + 3] = 255;
            } else {
                segmentsData[offset] = Math.round(gray * 0.55);
                segmentsData[offset + 1] = Math.round(gray * 0.55);
                segmentsData[offset + 2] = Math.round(gray * 0.55);
                segmentsData[offset + 3] = 255;
            }
            let boundary = false;
            if (isAccepted) {
                if (sourceX <= 0 || sourceX >= sourceWidth - 1 || sourceY <= 0 || sourceY >= sourceHeight - 1 ||
                    labels[sourceIndex - 1] !== label ||
                    labels[sourceIndex + 1] !== label ||
                    labels[sourceIndex - sourceWidth] !== label ||
                    labels[sourceIndex + sourceWidth] !== label) {
                    boundary = true;
                }
            }
            boundariesData[offset] = boundary ? 255 : gray;
            boundariesData[offset + 1] = boundary ? 70 : gray;
            boundariesData[offset + 2] = boundary ? 46 : gray;
            boundariesData[offset + 3] = 255;
            seedsData[offset] = seedMarks[sourceIndex] ? 48 : gray;
            seedsData[offset + 1] = seedMarks[sourceIndex] ? 238 : gray;
            seedsData[offset + 2] = seedMarks[sourceIndex] ? 255 : gray;
            seedsData[offset + 3] = 255;
        }
    }
    return {
        width,
        height,
        sourceWidth,
        sourceHeight,
        format: 'rgba8-depth-regions',
        data: segmentsData,
        segmentsData,
        boundariesData,
        seedsData
    };
}

function collectDepthRegionAreas(extracted, message, pixels) {
    if (!extracted || !extracted.scores || !extracted.width || !extracted.height) {
        return {
            areas: [],
            depthRegionPreview: null,
            depthRegionDiagnostics: {
                seedCount: 0,
                acceptedRegionCount: 0,
                rejectedEdgeOnlyCount: 0,
                rejectedLowContrastCount: 0,
                rejectedTraceFailedCount: 0,
                rejectedTooSmallCount: 0,
                overlapClippedCount: 0
            }
        };
    }
    const strictness = sanitizeDepthRegionStrictness(message && message.depthRegionStrictness);
    const minAreaScale = sanitizeDepthRegionMinAreaScale(message && message.depthRegionMinAreaScale);
    const sensitivity = sanitizeAiHeightSensitivity(message && message.sensitivity);
    const maxAreas = clamp(Math.round(toNumber(message && message.maxAreas, 72)), 1, 96);
    const maxPoints = clamp(Math.round(toNumber(message && message.maxPointsPerArea, 72)), 24, 160);
    const maxHeightM = Math.max(0.5, Math.abs(toNumber(message && message.maxHeightM, 12)));
    const groundHeightM = toNumber(message && message.groundHeightM, 0);
    const fields = buildDepthRegionFields(extracted, strictness);
    const width = fields.width;
    const height = fields.height;
    const total = width * height;
    const seedInfo = findDepthRegionSeeds(fields, { strictness, maxAreas });
    const grown = growDepthRegionsFromSeeds(fields, seedInfo, { strictness });
    const mergedLabelCount = mergeWeakDepthRegionBoundaries(grown.labels, grown.labelCount, fields, strictness);
    const regionPixels = Array.from({ length: mergedLabelCount }, () => []);
    for (let index = 0; index < total; index += 1) {
        const label = grown.labels[index];
        if (label >= 0 && label < mergedLabelCount) regionPixels[label].push(index);
    }
    const mark = new Uint8Array(total);
    const diagnostics = {
        seedCount: seedInfo.seeds.length,
        acceptedRegionCount: 0,
        rejectedEdgeOnlyCount: 0,
        rejectedLowContrastCount: 0,
        rejectedTraceFailedCount: 0,
        rejectedTooSmallCount: 0,
        overlapClippedCount: 0,
        strictness: Math.round(strictness * 100) / 100,
        minAreaScale: Math.round(minAreaScale * 100) / 100,
        candidateRegionCount: mergedLabelCount
    };
    const minPixels = Math.max(10, Math.round(total * 0.00018 * minAreaScale * clamp(strictness, 0.75, 1.35)));
    const lowContrastCut = clamp(0.024 * strictness, 0.014, 0.052);
    const regions = [];
    for (let label = 0; label < regionPixels.length; label += 1) {
        const list = regionPixels[label];
        if (!list || list.length < minPixels) {
            diagnostics.rejectedTooSmallCount += 1;
            continue;
        }
        const bounds = pixelBounds(list, width);
        const boxWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
        const boxHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
        const boxArea = boxWidth * boxHeight;
        const fillRatio = list.length / Math.max(1, boxArea);
        const aspect = Math.max(boxWidth, boxHeight) / Math.max(1, Math.min(boxWidth, boxHeight));
        const boundaryRatio = getDepthRegionBoundaryRatio(list, grown.labels, width, height, label);
        if (fillRatio < 0.16 || (fillRatio < 0.28 && aspect > 7.5) || (boundaryRatio > 0.78 && fillRatio < 0.36)) {
            diagnostics.rejectedEdgeOnlyCount += 1;
            continue;
        }
        let sumRaw = 0;
        let sumRise = 0;
        let sumGradient = 0;
        list.forEach((pixel) => {
            sumRaw += fields.raw[pixel];
            sumRise += fields.localRise[pixel];
            sumGradient += fields.gradient[pixel];
            mark[pixel] = 1;
        });
        const meanRaw = sumRaw / Math.max(1, list.length);
        const meanRise = sumRise / Math.max(1, list.length);
        const meanGradient = sumGradient / Math.max(1, list.length);
        const background = getDepthRegionBackgroundMedian(fields, grown.labels, label, bounds);
        const contrast = meanRaw - background;
        const areaRatio = list.length / Math.max(1, total);
        if (contrast < lowContrastCut || (areaRatio > 0.18 && contrast < lowContrastCut * 2.1) || (meanGradient > 0.72 && contrast < lowContrastCut * 2)) {
            diagnostics.rejectedLowContrastCount += 1;
            list.forEach((pixel) => { mark[pixel] = 0; });
            continue;
        }
        const polygon = buildBoundaryTracePolygon(list, mark, width, height, maxPoints);
        list.forEach((pixel) => { mark[pixel] = 0; });
        if (!polygon || polygon.length < 3 || polygonArea(polygon) <= 0.000001) {
            diagnostics.rejectedTraceFailedCount += 1;
            continue;
        }
        const normalizedArea = polygonArea(polygon);
        const altitudeRatio = clamp(0.14 + meanRaw * 0.72 + meanRise * 0.18 + sensitivity * 0.015, 0, 1);
        const altitudeM = groundHeightM + altitudeRatio * (maxHeightM - groundHeightM);
        const confidence = clamp(0.45 + contrast * 2.4 + fillRatio * 0.22 - meanGradient * 0.12, 0.2, 0.98);
        regions.push({
            label,
            pixels: list.length,
            polygon,
            altitudeM,
            confidence,
            normalizedArea,
            contrast,
            fillRatio,
            source: 'depth-region',
            name: 'Faithful Depth ' + formatSignedMeters(altitudeM - groundHeightM)
        });
    }
    regions.sort((a, b) => {
        const scoreA = a.confidence * 1.6 + Math.min(0.35, a.normalizedArea * 8) + a.contrast;
        const scoreB = b.confidence * 1.6 + Math.min(0.35, b.normalizedArea * 8) + b.contrast;
        return scoreB - scoreA;
    });
    const acceptedRegions = regions.slice(0, maxAreas);
    diagnostics.acceptedRegionCount = acceptedRegions.length;
    const areas = acceptedRegions.map((region) => ({
        polygon: region.polygon,
        altitudeM: region.altitudeM,
        confidence: Math.round(region.confidence * 1000) / 1000,
        source: region.source,
        label: region.name
    }));
    const preview = (message && message.debugRegionPreview) || (message && message.debugDepthPreview)
        ? buildDepthRegionPreview(fields, grown.labels, acceptedRegions, seedInfo.seeds, 512)
        : null;
    return {
        areas,
        depthRegionPreview: preview,
        depthRegionDiagnostics: diagnostics
    };
}

function getDepthModelTier(modelId) {
    const value = String(modelId || '').toLowerCase();
    if (value.indexOf('large') !== -1) return 3;
    if (value.indexOf('base') !== -1) return 2;
    if (value.indexOf('small') !== -1) return 1;
    return 0;
}

function getRequestedDepthTier(qualityMode) {
    const mode = sanitizeQualityMode(qualityMode);
    return isLargeDepthQualityMode(mode) ? 3 : 2;
}

function normalizeDepthFallbackChain(chain) {
    return (Array.isArray(chain) ? chain : []).map((entry) => {
        return {
            modelId: String(entry && entry.modelId || ''),
            backend: String(entry && entry.backend || ''),
            device: String(entry && entry.device || ''),
            dtype: String(entry && entry.dtype || ''),
            status: String(entry && entry.status || ''),
            error: String(entry && entry.error || '')
        };
    });
}

function didDepthFallbackOccur(qualityMode, loaded, fallbackChain) {
    const requestedTier = getRequestedDepthTier(qualityMode);
    const loadedTier = getDepthModelTier(loaded && loaded.modelId);
    return loadedTier > 0 && loadedTier < requestedTier;
}

function buildDepthDebugPayload(message, qualityMode, pixels, extracted, loaded, fallbackChain, rawInputUsed) {
    const chain = normalizeDepthFallbackChain(fallbackChain);
    const analysisMaxDimension = Math.max(0, Math.round(toNumber(message && message.analysisMaxDimension, 0)));
    const includePreview = !!(message && message.debugDepthPreview) || isFaithfulDepthMode(qualityMode);
    return {
        rawDepthPreview: includePreview ? buildRawDepthPreview(extracted, 512) : null,
        depthModelUsed: String(loaded && loaded.modelId || ''),
        depthBackendUsed: String(loaded && loaded.backend || ''),
        depthFallbackChain: chain,
        depthFallbackOccurred: didDepthFallbackOccur(qualityMode, loaded, chain),
        analysisSize: {
            inputWidth: Math.max(0, Math.round(toNumber(pixels && pixels.width, 0))),
            inputHeight: Math.max(0, Math.round(toNumber(pixels && pixels.height, 0))),
            depthWidth: Math.max(0, Math.round(toNumber(extracted && extracted.width, 0))),
            depthHeight: Math.max(0, Math.round(toNumber(extracted && extracted.height, 0))),
            analysisMaxDimension
        },
        shadowNeutralizationDisabled: !!rawInputUsed
    };
}

function boxBlurFloat(source, width, height, radius) {
    const safeRadius = Math.max(0, Math.min(24, Math.round(toNumber(radius, 0))));
    const total = width * height;
    if (!safeRadius) return new Float32Array(source);
    const temp = new Float32Array(total);
    const output = new Float32Array(total);
    const windowSize = safeRadius * 2 + 1;
    for (let y = 0; y < height; y += 1) {
        const rowOffset = y * width;
        let running = 0;
        for (let x = -safeRadius; x <= safeRadius; x += 1) {
            running += source[rowOffset + Math.min(width - 1, Math.max(0, x))];
        }
        for (let x = 0; x < width; x += 1) {
            temp[rowOffset + x] = running / windowSize;
            const removeX = Math.max(0, x - safeRadius);
            const addX = Math.min(width - 1, x + safeRadius + 1);
            running += source[rowOffset + addX] - source[rowOffset + removeX];
        }
    }
    for (let x = 0; x < width; x += 1) {
        let running = 0;
        for (let y = -safeRadius; y <= safeRadius; y += 1) {
            running += temp[Math.min(height - 1, Math.max(0, y)) * width + x];
        }
        for (let y = 0; y < height; y += 1) {
            output[y * width + x] = running / windowSize;
            const removeY = Math.max(0, y - safeRadius);
            const addY = Math.min(height - 1, y + safeRadius + 1);
            running += temp[addY * width + x] - temp[removeY * width + x];
        }
    }
    return output;
}

function minFilterFloat(source, width, height, radius) {
    const safeRadius = Math.max(0, Math.min(48, Math.round(toNumber(radius, 0))));
    const total = width * height;
    if (!safeRadius) return new Float32Array(source);
    const temp = new Float32Array(total);
    const output = new Float32Array(total);
    const queue = new Int32Array(Math.max(width, height));
    for (let y = 0; y < height; y += 1) {
        const rowOffset = y * width;
        let head = 0;
        let tail = 0;
        let nextAdd = 0;
        for (let x = 0; x < width; x += 1) {
            const addUntil = Math.min(width - 1, x + safeRadius);
            while (nextAdd <= addUntil) {
                const value = source[rowOffset + nextAdd];
                while (tail > head && source[rowOffset + queue[tail - 1]] >= value) tail -= 1;
                queue[tail] = nextAdd;
                tail += 1;
                nextAdd += 1;
            }
            const minAllowed = x - safeRadius;
            while (tail > head && queue[head] < minAllowed) head += 1;
            temp[rowOffset + x] = source[rowOffset + queue[head]];
        }
    }
    for (let x = 0; x < width; x += 1) {
        let head = 0;
        let tail = 0;
        let nextAdd = 0;
        for (let y = 0; y < height; y += 1) {
            const addUntil = Math.min(height - 1, y + safeRadius);
            while (nextAdd <= addUntil) {
                const value = temp[nextAdd * width + x];
                while (tail > head && temp[queue[tail - 1] * width + x] >= value) tail -= 1;
                queue[tail] = nextAdd;
                tail += 1;
                nextAdd += 1;
            }
            const minAllowed = y - safeRadius;
            while (tail > head && queue[head] < minAllowed) head += 1;
            output[y * width + x] = temp[queue[head] * width + x];
        }
    }
    return output;
}

function buildDepthTerrainField(depthScores, width, height, sensitivity) {
    const total = width * height;
    const smooth = boxBlurFloat(depthScores, width, height, sensitivity >= 2.2 ? 1 : 2);
    const broad = boxBlurFloat(depthScores, width, height, Math.max(6, Math.round(Math.min(width, height) / 28)));
    const field = new Float32Array(total);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const index = y * width + x;
            const left = smooth[y * width + Math.max(0, x - 1)];
            const right = smooth[y * width + Math.min(width - 1, x + 1)];
            const up = smooth[Math.max(0, y - 1) * width + x];
            const down = smooth[Math.min(height - 1, y + 1) * width + x];
            const gradient = Math.sqrt((right - left) * (right - left) + (down - up) * (down - up));
            const localRise = Math.max(0, smooth[index] - broad[index]);
            field[index] = smooth[index] * 0.58 + localRise * 1.15 + gradient * 0.82;
        }
    }
    normalizeScores(field);
    return boxBlurFloat(field, width, height, sensitivity >= 2.3 ? 1 : 0);
}

function invertScores(scores) {
    const output = new Float32Array(scores.length);
    for (let index = 0; index < scores.length; index += 1) {
        output[index] = 1 - clamp(scores[index], 0, 1);
    }
    return output;
}

function buildImageFeatureFields(pixels, width, height) {
    const total = width * height;
    const empty = {
        structure: new Float32Array(total),
        roof: new Float32Array(total),
        outline: new Float32Array(total),
        road: new Float32Array(total),
        shadow: new Float32Array(total)
    };
    if (!pixels || !pixels.data || !pixels.width || !pixels.height) return empty;
    const sourceWidth = Math.max(1, Math.round(toNumber(pixels.width, 1)));
    const sourceHeight = Math.max(1, Math.round(toNumber(pixels.height, 1)));
    const sourceData = pixels.data;
    const lumaField = new Float32Array(total);
    const chromaField = new Float32Array(total);
    const alphaField = new Float32Array(total);
    for (let y = 0; y < height; y += 1) {
        const sourceY = Math.min(sourceHeight - 1, Math.max(0, Math.floor(((y + 0.5) * sourceHeight) / height)));
        for (let x = 0; x < width; x += 1) {
            const sourceX = Math.min(sourceWidth - 1, Math.max(0, Math.floor(((x + 0.5) * sourceWidth) / width)));
            const sourceOffset = (sourceY * sourceWidth + sourceX) * 4;
            const r = Number(sourceData[sourceOffset]) || 0;
            const g = Number(sourceData[sourceOffset + 1]) || 0;
            const b = Number(sourceData[sourceOffset + 2]) || 0;
            const alpha = clamp((Number(sourceData[sourceOffset + 3]) || 255) / 255, 0, 1);
            const maxChannel = Math.max(r, g, b);
            const minChannel = Math.min(r, g, b);
            const luma = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
            const chroma = (maxChannel - minChannel) / 255;
            const index = y * width + x;
            lumaField[index] = luma * alpha;
            chromaField[index] = chroma * alpha;
            alphaField[index] = alpha;
        }
    }
    const broadRadius = Math.max(2, Math.round(Math.min(width, height) / 96));
    const broadLuma = boxBlurFloat(lumaField, width, height, broadRadius);
    const broadChroma = boxBlurFloat(chromaField, width, height, broadRadius);
    const structure = new Float32Array(total);
    const roof = new Float32Array(total);
    const outline = new Float32Array(total);
    const road = new Float32Array(total);
    const shadow = new Float32Array(total);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const index = y * width + x;
            const luma = lumaField[index];
            const chroma = chromaField[index];
            const left = lumaField[y * width + Math.max(0, x - 1)];
            const right = lumaField[y * width + Math.min(width - 1, x + 1)];
            const up = lumaField[Math.max(0, y - 1) * width + x];
            const down = lumaField[Math.min(height - 1, y + 1) * width + x];
            const chromaLeft = chromaField[y * width + Math.max(0, x - 1)];
            const chromaRight = chromaField[y * width + Math.min(width - 1, x + 1)];
            const chromaUp = chromaField[Math.max(0, y - 1) * width + x];
            const chromaDown = chromaField[Math.min(height - 1, y + 1) * width + x];
            const lumaEdge = Math.sqrt((right - left) * (right - left) + (down - up) * (down - up));
            const chromaEdge = Math.sqrt((chromaRight - chromaLeft) * (chromaRight - chromaLeft) + (chromaDown - chromaUp) * (chromaDown - chromaUp));
            const localLumaDelta = luma - broadLuma[index];
            const localContrast = Math.abs(localLumaDelta);
            const chromaLift = Math.max(0, chroma - broadChroma[index] * 0.62);
            const shadowLike = alphaField[index] > 0.35 && chroma < 0.24 && luma < 0.58 && localLumaDelta < -0.065
                ? clamp((-localLumaDelta - 0.045) * 5.8 + (0.24 - chroma) * 0.45, 0, 1)
                : 0;
            const nonShadow = 1 - shadowLike * 0.88;
            const smoothNeutral = clamp((1 - chroma * 3.2) * (1 - Math.min(1, (lumaEdge + localContrast) * 8)), 0, 1);
            const midLuma = 1 - Math.min(1, Math.abs(luma - 0.58) * 2.4);
            shadow[index] = shadowLike;
            road[index] = clamp(smoothNeutral * midLuma * nonShadow, 0, 1);
            structure[index] = (chromaEdge * 1.18 + lumaEdge * 0.6 + localContrast * 0.34 + chromaLift * 0.2) * nonShadow;
            const materialSignal = chroma * 0.38 + chromaLift * 0.68 + Math.max(0, localLumaDelta) * 0.38;
            const outlineSignal = chromaEdge * 0.56 + lumaEdge * 0.42 + localContrast * 0.36;
            const neutralBuildingSignal = clamp((1 - chroma * 2.1) * outlineSignal * 0.72, 0, 1);
            const darkLineSignal = clamp((broadLuma[index] - luma - 0.025) * 4.8, 0, 1) * clamp(1 - chroma * 1.8, 0, 1);
            outline[index] = (lumaEdge * 0.92 + chromaEdge * 0.5 + localContrast * 0.44 + darkLineSignal * 0.58) * nonShadow;
            roof[index] = clamp((materialSignal + outlineSignal + neutralBuildingSignal) * nonShadow - road[index] * 0.08, 0, 1);
        }
    }
    normalizeScores(structure);
    normalizeScores(roof);
    normalizeScores(outline);
    normalizeScores(road);
    return {
        structure: boxBlurFloat(structure, width, height, 1),
        roof: boxBlurFloat(roof, width, height, 1),
        outline: boxBlurFloat(outline, width, height, 1),
        road: boxBlurFloat(road, width, height, 2),
        shadow
    };
}

function buildImageStructureField(pixels, width, height) {
    return buildImageFeatureFields(pixels, width, height).structure;
}

function getTensorLikeData(value) {
    const tensor = Array.isArray(value) ? value[0] : value;
    if (!tensor) return null;
    return {
        data: tensor.data || tensor.cpuData || tensor.ort_tensor && tensor.ort_tensor.data || null,
        dims: Array.isArray(tensor.dims) ? tensor.dims.slice() : Array.isArray(tensor.shape) ? tensor.shape.slice() : []
    };
}

function buildDinoFieldFromTokenFeatures(data, tokenCount, channels, targetWidth, targetHeight, skipFirstToken) {
    const firstToken = skipFirstToken ? 1 : 0;
    const spatialTokens = Math.max(0, tokenCount - firstToken);
    if (!data || spatialTokens < 4 || channels < 4) return null;
    let gridW = Math.max(1, Math.round(Math.sqrt(spatialTokens * targetWidth / Math.max(1, targetHeight))));
    let gridH = Math.max(1, Math.round(spatialTokens / gridW));
    if (gridW * gridH > spatialTokens) gridH = Math.max(1, Math.floor(spatialTokens / gridW));
    while (gridW * gridH > spatialTokens && gridW > 1) gridW -= 1;
    if (gridW * gridH < 4) return null;
    const tokenBoundary = new Float32Array(gridW * gridH);
    const tokenSaliency = new Float32Array(gridW * gridH);
    const step = Math.max(1, Math.floor(channels / 32));
    function tokenOffset(tokenIndex) {
        return (firstToken + tokenIndex) * channels;
    }
    function tokenDiff(a, b) {
        const ao = tokenOffset(a);
        const bo = tokenOffset(b);
        let sum = 0;
        let count = 0;
        for (let channel = 0; channel < channels; channel += step) {
            sum += Math.abs((Number(data[ao + channel]) || 0) - (Number(data[bo + channel]) || 0));
            count += 1;
        }
        return sum / Math.max(1, count);
    }
    for (let y = 0; y < gridH; y += 1) {
        for (let x = 0; x < gridW; x += 1) {
            const index = y * gridW + x;
            let boundary = 0;
            let comparisons = 0;
            if (x < gridW - 1) {
                boundary += tokenDiff(index, index + 1);
                comparisons += 1;
            }
            if (y < gridH - 1) {
                boundary += tokenDiff(index, index + gridW);
                comparisons += 1;
            }
            let energy = 0;
            let energyCount = 0;
            const offset = tokenOffset(index);
            for (let channel = 0; channel < channels; channel += step) {
                const value = Number(data[offset + channel]) || 0;
                energy += value * value;
                energyCount += 1;
            }
            tokenBoundary[index] = boundary / Math.max(1, comparisons);
            tokenSaliency[index] = Math.sqrt(energy / Math.max(1, energyCount));
        }
    }
    normalizeScores(tokenBoundary);
    normalizeScores(tokenSaliency);
    const boundary = new Float32Array(targetWidth * targetHeight);
    const saliency = new Float32Array(targetWidth * targetHeight);
    for (let y = 0; y < targetHeight; y += 1) {
        const gy = clamp(Math.floor(((y + 0.5) / targetHeight) * gridH), 0, gridH - 1);
        for (let x = 0; x < targetWidth; x += 1) {
            const gx = clamp(Math.floor(((x + 0.5) / targetWidth) * gridW), 0, gridW - 1);
            const sourceIndex = gy * gridW + gx;
            const targetIndex = y * targetWidth + x;
            boundary[targetIndex] = tokenBoundary[sourceIndex];
            saliency[targetIndex] = tokenSaliency[sourceIndex];
        }
    }
    return {
        boundary: boxBlurFloat(boundary, targetWidth, targetHeight, 1),
        saliency: boxBlurFloat(saliency, targetWidth, targetHeight, 1),
        gridWidth: gridW,
        gridHeight: gridH
    };
}

async function buildDinoFeatureFields(pixels, targetWidth, targetHeight, requestId) {
    const loaded = await loadDinoFeatureExtractor(requestId);
    let imageUrl = '';
    try {
        imageUrl = await pixelsToObjectUrl(pixels);
        postProgress(requestId, 'Extracting DINOv2 visual features');
        let output = null;
        try {
            output = await loaded.extractor(imageUrl, { pooling: 'none', normalize: false });
        } catch (error) {
            output = await loaded.extractor(imageUrl);
        }
        const tensor = getTensorLikeData(output);
        const data = tensor && tensor.data;
        const dims = tensor && tensor.dims || [];
        if (!data || data.length < 8 || dims.length < 2) throw new Error('DINO_FEATURE_OUTPUT_UNSUPPORTED');
        let field = null;
        if (dims.length >= 3) {
            const tokenCount = Math.max(1, Math.round(toNumber(dims[dims.length - 2], 1)));
            const channels = Math.max(1, Math.round(toNumber(dims[dims.length - 1], 1)));
            const maybeSpatial = tokenCount - 1;
            const skipFirst = maybeSpatial >= 4 && Math.abs(Math.round(Math.sqrt(maybeSpatial)) * Math.round(Math.sqrt(maybeSpatial)) - maybeSpatial) <= 2;
            field = buildDinoFieldFromTokenFeatures(data, tokenCount, channels, targetWidth, targetHeight, skipFirst);
        }
        if (!field && dims.length === 2) {
            const tokenCount = Math.max(1, Math.round(toNumber(dims[0], 1)));
            const channels = Math.max(1, Math.round(toNumber(dims[1], 1)));
            field = buildDinoFieldFromTokenFeatures(data, tokenCount, channels, targetWidth, targetHeight, false);
        }
        if (!field) throw new Error('DINO_PATCH_FEATURES_UNAVAILABLE');
        return {
            boundary: field.boundary,
            saliency: field.saliency,
            backend: loaded.backend,
            modelId: loaded.modelId,
            gridWidth: field.gridWidth,
            gridHeight: field.gridHeight
        };
    } finally {
        if (imageUrl) {
            try {
                URL.revokeObjectURL(imageUrl);
            } catch (error) {
            }
        }
    }
}

function blendDinoFeatureFields(imageFeatures, dinoFields) {
    if (!dinoFields || !dinoFields.boundary || !dinoFields.saliency) return imageFeatures;
    const total = Math.max(dinoFields.boundary.length, imageFeatures && imageFeatures.structure && imageFeatures.structure.length || 0);
    const output = {
        structure: new Float32Array(total),
        roof: new Float32Array(total),
        outline: new Float32Array(total),
        road: imageFeatures && imageFeatures.road || new Float32Array(total),
        shadow: imageFeatures && imageFeatures.shadow || new Float32Array(total)
    };
    for (let index = 0; index < total; index += 1) {
        const boundary = dinoFields.boundary && index < dinoFields.boundary.length ? clamp(dinoFields.boundary[index], 0, 1) : 0;
        const saliency = dinoFields.saliency && index < dinoFields.saliency.length ? clamp(dinoFields.saliency[index], 0, 1) : 0;
        const structure = imageFeatures && imageFeatures.structure && index < imageFeatures.structure.length ? clamp(imageFeatures.structure[index], 0, 1) : 0;
        const roof = imageFeatures && imageFeatures.roof && index < imageFeatures.roof.length ? clamp(imageFeatures.roof[index], 0, 1) : 0;
        const outline = imageFeatures && imageFeatures.outline && index < imageFeatures.outline.length ? clamp(imageFeatures.outline[index], 0, 1) : 0;
        output.structure[index] = Math.max(structure, boundary * 0.82, saliency * 0.2);
        output.roof[index] = Math.max(roof, saliency * 0.32 + boundary * 0.18);
        output.outline[index] = Math.max(outline, boundary * 0.92);
    }
    normalizeScores(output.structure);
    normalizeScores(output.roof);
    normalizeScores(output.outline);
    return output;
}

function blendScoreFields(base, detail, detailWeight) {
    const total = base && base.length || 0;
    const output = new Float32Array(total);
    const weight = clamp(toNumber(detailWeight, 0), 0, 0.5);
    const baseWeight = 1 - weight;
    for (let index = 0; index < total; index += 1) {
        const detailValue = detail && index < detail.length ? detail[index] : 0;
        output[index] = clamp(base[index], 0, 1) * baseWeight + clamp(detailValue, 0, 1) * weight;
    }
    normalizeScores(output);
    return output;
}

function combineMaskFields(primary, secondary, secondaryWeight) {
    const total = Math.max(primary && primary.length || 0, secondary && secondary.length || 0);
    const output = new Float32Array(total);
    const weight = clamp(toNumber(secondaryWeight, 0.25), 0, 1);
    for (let index = 0; index < total; index += 1) {
        const primaryValue = primary && index < primary.length ? clamp(primary[index], 0, 1) : 0;
        const secondaryValue = secondary && index < secondary.length ? clamp(secondary[index], 0, 1) : 0;
        output[index] = Math.max(primaryValue, secondaryValue * weight);
    }
    return output;
}

function suppressScoreField(base, mask, amount) {
    const total = base && base.length || 0;
    const output = new Float32Array(total);
    const strength = clamp(toNumber(amount, 0), 0, 1);
    for (let index = 0; index < total; index += 1) {
        const maskValue = mask && index < mask.length ? clamp(mask[index], 0, 1) : 0;
        output[index] = clamp(base[index], 0, 1) * (1 - maskValue * strength);
    }
    return output;
}

function buildShadowNeutralizedPixels(pixels) {
    if (!pixels || !pixels.data || !pixels.width || !pixels.height) return pixels;
    const width = Math.max(1, Math.round(toNumber(pixels.width, 1)));
    const height = Math.max(1, Math.round(toNumber(pixels.height, 1)));
    const sourceData = pixels.data;
    const total = width * height;
    const lumaField = new Float32Array(total);
    const chromaField = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        const offset = index * 4;
        const r = Number(sourceData[offset]) || 0;
        const g = Number(sourceData[offset + 1]) || 0;
        const b = Number(sourceData[offset + 2]) || 0;
        const maxChannel = Math.max(r, g, b);
        const minChannel = Math.min(r, g, b);
        lumaField[index] = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
        chromaField[index] = (maxChannel - minChannel) / 255;
    }
    const broad = boxBlurFloat(lumaField, width, height, Math.max(4, Math.round(Math.min(width, height) / 48)));
    const output = new Uint8ClampedArray(sourceData.length);
    for (let index = 0; index < total; index += 1) {
        const offset = index * 4;
        const luma = lumaField[index];
        const chroma = chromaField[index];
        const localDelta = luma - broad[index];
        const isCastShadow = chroma < 0.25 && luma < 0.62 && localDelta < -0.07;
        if (isCastShadow) {
            const targetLuma = clamp(Math.min(0.72, broad[index] - 0.025), luma, luma + 0.28);
            const scale = luma > 0.01 ? targetLuma / luma : 1;
            output[offset] = clamp(Math.round((Number(sourceData[offset]) || 0) * scale), 0, 255);
            output[offset + 1] = clamp(Math.round((Number(sourceData[offset + 1]) || 0) * scale), 0, 255);
            output[offset + 2] = clamp(Math.round((Number(sourceData[offset + 2]) || 0) * scale), 0, 255);
            output[offset + 3] = sourceData[offset + 3];
        } else {
            output[offset] = sourceData[offset];
            output[offset + 1] = sourceData[offset + 1];
            output[offset + 2] = sourceData[offset + 2];
            output[offset + 3] = sourceData[offset + 3];
        }
    }
    return { width, height, data: output };
}

function distancePointToSegment(point, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    if (lengthSq <= 0.0000001) {
        const ox = point.x - a.x;
        const oy = point.y - a.y;
        return Math.sqrt(ox * ox + oy * oy);
    }
    const t = clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSq, 0, 1);
    const x = a.x + dx * t;
    const y = a.y + dy * t;
    const ox = point.x - x;
    const oy = point.y - y;
    return Math.sqrt(ox * ox + oy * oy);
}

function simplifyLine(points, epsilon) {
    if (!Array.isArray(points) || points.length <= 2) return points || [];
    let maxDistance = 0;
    let splitIndex = 0;
    const first = points[0];
    const last = points[points.length - 1];
    for (let index = 1; index < points.length - 1; index += 1) {
        const distance = distancePointToSegment(points[index], first, last);
        if (distance > maxDistance) {
            maxDistance = distance;
            splitIndex = index;
        }
    }
    if (maxDistance <= epsilon) return [first, last];
    const left = simplifyLine(points.slice(0, splitIndex + 1), epsilon);
    const right = simplifyLine(points.slice(splitIndex), epsilon);
    return left.slice(0, -1).concat(right);
}

function simplifyClosedPolygon(points, maxPoints) {
    const source = Array.isArray(points) ? points.slice() : [];
    if (source.length <= 3) return source;
    const limit = Math.max(3, Math.min(256, Math.round(toNumber(maxPoints, 96))));
    let epsilon = 0.002;
    let simplified = source;
    while (simplified.length > limit && epsilon < 0.08) {
        simplified = simplifyLine(source.concat([source[0]]), epsilon).slice(0, -1);
        epsilon *= 1.55;
    }
    if (simplified.length > limit) {
        const reduced = [];
        const step = simplified.length / limit;
        for (let index = 0; index < limit; index += 1) {
            reduced.push(simplified[Math.floor(index * step)]);
        }
        simplified = reduced;
    }
    return simplified.length >= 3 ? simplified : source.slice(0, Math.min(source.length, limit));
}

function polygonArea(points) {
    if (!Array.isArray(points) || points.length < 3) return 0;
    let area = 0;
    for (let index = 0; index < points.length; index += 1) {
        const current = points[index];
        const next = points[(index + 1) % points.length];
        area += current.x * next.y - next.x * current.y;
    }
    return Math.abs(area) / 2;
}

function polygonBounds(points) {
    const bounds = { minX: 1, minY: 1, maxX: 0, maxY: 0 };
    (Array.isArray(points) ? points : []).forEach((point) => {
        bounds.minX = Math.min(bounds.minX, clamp(point && point.x, 0, 1));
        bounds.minY = Math.min(bounds.minY, clamp(point && point.y, 0, 1));
        bounds.maxX = Math.max(bounds.maxX, clamp(point && point.x, 0, 1));
        bounds.maxY = Math.max(bounds.maxY, clamp(point && point.y, 0, 1));
    });
    return bounds;
}

function boundsArea(bounds) {
    if (!bounds) return 0;
    return Math.max(0, bounds.maxX - bounds.minX) * Math.max(0, bounds.maxY - bounds.minY);
}

function boundsOverlapRatio(a, b) {
    if (!a || !b) return 0;
    const minX = Math.max(a.minX, b.minX);
    const minY = Math.max(a.minY, b.minY);
    const maxX = Math.min(a.maxX, b.maxX);
    const maxY = Math.min(a.maxY, b.maxY);
    const overlap = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
    const smaller = Math.max(0.000001, Math.min(boundsArea(a), boundsArea(b)));
    return overlap / smaller;
}

function areaCentroidDistance(a, b) {
    const ax = a && a.centroid && a.centroid.x || 0;
    const ay = a && a.centroid && a.centroid.y || 0;
    const bx = b && b.centroid && b.centroid.x || 0;
    const by = b && b.centroid && b.centroid.y || 0;
    const dx = ax - bx;
    const dy = ay - by;
    return Math.sqrt(dx * dx + dy * dy);
}

function isDuplicateArea(candidate, existing) {
    const candidateBounds = polygonBounds(candidate.points);
    for (let index = 0; index < existing.length; index += 1) {
        const area = existing[index];
        const overlap = boundsOverlapRatio(candidateBounds, polygonBounds(area.points));
        const distance = areaCentroidDistance(candidate, area);
        if (overlap > 0.74) return true;
        if (overlap > 0.48 && distance < 0.06) return true;
    }
    return false;
}

function mergeAreas(primary, secondary, maxAreas) {
    const merged = [];
    function add(area) {
        if (!area || !Array.isArray(area.points) || area.points.length < 3) return;
        if (isDuplicateArea(area, merged)) return;
        merged.push(area);
    }
    (Array.isArray(primary) ? primary : []).forEach(add);
    (Array.isArray(secondary) ? secondary : []).forEach(add);
    return merged.sort((a, b) => {
        if (b.confidence !== a.confidence) return b.confidence - a.confidence;
        return b.pixelCount - a.pixelCount;
    }).slice(0, maxAreas);
}

function buildRadialPolygon(boundary, maxPoints) {
    if (!Array.isArray(boundary) || boundary.length < 3) return [];
    let centerX = 0;
    let centerY = 0;
    boundary.forEach((point) => {
        centerX += point.x;
        centerY += point.y;
    });
    centerX /= boundary.length;
    centerY /= boundary.length;
    const binCount = Math.max(24, Math.min(360, Math.round(toNumber(maxPoints, 96) * 2)));
    const bins = new Array(binCount);
    boundary.forEach((point) => {
        const dx = point.x - centerX;
        const dy = point.y - centerY;
        let bin = Math.floor(((Math.atan2(dy, dx) + Math.PI) / (Math.PI * 2)) * binCount);
        bin = Math.max(0, Math.min(binCount - 1, bin));
        const distance = dx * dx + dy * dy;
        if (!bins[bin] || distance > bins[bin].distance) {
            bins[bin] = { x: point.x, y: point.y, distance };
        }
    });
    const polygon = bins.filter(Boolean).map((point) => ({ x: point.x, y: point.y }));
    return polygon.length >= 3 ? simplifyClosedPolygon(polygon, maxPoints) : [];
}

function pointKey(x, y) {
    return String(x) + ',' + String(y);
}

function addBoundarySegment(segmentsByStart, x1, y1, x2, y2) {
    const key = pointKey(x1, y1);
    if (!segmentsByStart[key]) segmentsByStart[key] = [];
    segmentsByStart[key].push({ x1, y1, x2, y2 });
}

function traceBoundaryLoops(segmentsByStart) {
    const loops = [];
    Object.keys(segmentsByStart).forEach((startKey) => {
        while (segmentsByStart[startKey] && segmentsByStart[startKey].length) {
            const first = segmentsByStart[startKey].pop();
            const loop = [{ x: first.x1, y: first.y1 }, { x: first.x2, y: first.y2 }];
            let currentX = first.x2;
            let currentY = first.y2;
            let guard = 0;
            while (guard < 20000) {
                guard += 1;
                const key = pointKey(currentX, currentY);
                const list = segmentsByStart[key];
                if (!list || !list.length) break;
                const next = list.pop();
                currentX = next.x2;
                currentY = next.y2;
                if (currentX === loop[0].x && currentY === loop[0].y) break;
                loop.push({ x: currentX, y: currentY });
            }
            if (loop.length >= 4) loops.push(loop);
        }
    });
    return loops;
}

function buildBoundaryTracePolygon(pixels, mark, width, height, maxPoints) {
    if (!Array.isArray(pixels) || pixels.length < 3 || !mark) return [];
    const segmentsByStart = {};
    pixels.forEach((pixel) => {
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        const up = y <= 0 || !mark[pixel - width];
        const right = x >= width - 1 || !mark[pixel + 1];
        const down = y >= height - 1 || !mark[pixel + width];
        const left = x <= 0 || !mark[pixel - 1];
        if (up) addBoundarySegment(segmentsByStart, x, y, x + 1, y);
        if (right) addBoundarySegment(segmentsByStart, x + 1, y, x + 1, y + 1);
        if (down) addBoundarySegment(segmentsByStart, x + 1, y + 1, x, y + 1);
        if (left) addBoundarySegment(segmentsByStart, x, y + 1, x, y);
    });
    const loops = traceBoundaryLoops(segmentsByStart);
    let best = [];
    let bestArea = 0;
    loops.forEach((loop) => {
        const polygon = loop.map((point) => ({
            x: clamp(point.x / width, 0, 1),
            y: clamp(point.y / height, 0, 1)
        }));
        const area = polygonArea(polygon);
        if (area > bestArea) {
            bestArea = area;
            best = polygon;
        }
    });
    return best.length >= 3 ? simplifyClosedPolygon(best, maxPoints) : [];
}

function buildPolygonFromComponent(pixels, mark, width, height, maxPoints) {
    const boundary = [];
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    pixels.forEach((pixel) => {
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        const isBoundary =
            x === 0 || y === 0 || x === width - 1 || y === height - 1 ||
            !mark[pixel - 1] ||
            !mark[pixel + 1] ||
            !mark[pixel - width] ||
            !mark[pixel + width];
        if (isBoundary) {
            boundary.push({
                x: clamp((x + 0.5) / width, 0, 1),
                y: clamp((y + 0.5) / height, 0, 1)
            });
        }
    });
    let polygon = boundary.length >= 12 ? buildBoundaryTracePolygon(pixels, mark, width, height, maxPoints) : [];
    if (polygon.length < 3 && boundary.length >= 12) {
        polygon = buildRadialPolygon(boundary, maxPoints);
    }
    if (polygon.length < 3) {
        polygon = [
            { x: minX / width, y: minY / height },
            { x: (maxX + 1) / width, y: minY / height },
            { x: (maxX + 1) / width, y: (maxY + 1) / height },
            { x: minX / width, y: (maxY + 1) / height }
        ];
    }
    return simplifyClosedPolygon(polygon, maxPoints).map((point) => ({
        x: Math.round(clamp(point.x, 0, 1) * 10000) / 10000,
        y: Math.round(clamp(point.y, 0, 1) * 10000) / 10000
    }));
}

function quantiles(values, levels) {
    const sorted = Array.prototype.slice.call(values || []).sort((a, b) => a - b);
    if (!sorted.length) return (Array.isArray(levels) ? levels : []).map(() => 0);
    return (Array.isArray(levels) ? levels : []).map((level) => {
        const index = clamp(Math.round((sorted.length - 1) * clamp(level, 0, 1)), 0, sorted.length - 1);
        return sorted[index];
    });
}

function growScoreComponent(scores, width, height, seed, threshold, claimed, scratch) {
    const visited = scratch.visited;
    const mark = scratch.mark;
    const queue = scratch.queue;
    visited.fill(0);
    let head = 0;
    let tail = 0;
    let sumScore = 0;
    let sumX = 0;
    let sumY = 0;
    const pixels = [];
    queue[tail] = seed;
    tail += 1;
    visited[seed] = 1;
    while (head < tail) {
        const current = queue[head];
        head += 1;
        if (claimed[current] || scores[current] < threshold) continue;
        pixels.push(current);
        mark[current] = 1;
        sumScore += scores[current];
        const x = current % width;
        const y = Math.floor(current / width);
        sumX += x;
        sumY += y;
        for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
                if (!dx && !dy) continue;
                const nx = x + dx;
                const ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                const neighbor = ny * width + nx;
                if (visited[neighbor]) continue;
                visited[neighbor] = 1;
                queue[tail] = neighbor;
                tail += 1;
            }
        }
    }
    return { pixels, sumScore, sumX, sumY };
}

function clearMarkedPixels(mark, pixels) {
    (Array.isArray(pixels) ? pixels : []).forEach((pixel) => {
        mark[pixel] = 0;
    });
}

function findLocalPeakCandidates(scores, width, height, floor, limit) {
    const candidates = [];
    for (let y = 1; y < height - 1; y += 1) {
        for (let x = 1; x < width - 1; x += 1) {
            const index = y * width + x;
            const value = scores[index];
            if (value < floor) continue;
            let isPeak = true;
            let strictlyHigher = false;
            for (let dy = -1; dy <= 1 && isPeak; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                    if (!dx && !dy) continue;
                    const other = scores[(y + dy) * width + x + dx];
                    if (other > value + 0.00001) {
                        isPeak = false;
                        break;
                    }
                    if (value > other + 0.004) strictlyHigher = true;
                }
            }
            if (isPeak && strictlyHigher) {
                candidates.push({ index, score: value });
            }
        }
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates.slice(0, Math.max(1, limit || candidates.length));
}

function findFaithfulSeedCandidates(scores, width, height, floor, limit) {
    const candidates = [];
    const step = width * height > 360000 ? 2 : 1;
    const tolerance = 0.006;
    for (let y = 1; y < height - 1; y += step) {
        for (let x = 1; x < width - 1; x += step) {
            const index = y * width + x;
            const value = clamp(scores[index], 0, 1);
            if (value < floor) continue;
            const left = clamp(scores[y * width + x - 1], 0, 1);
            const right = clamp(scores[y * width + x + 1], 0, 1);
            const up = clamp(scores[(y - 1) * width + x], 0, 1);
            const down = clamp(scores[(y + 1) * width + x], 0, 1);
            if (value + tolerance >= left && value + tolerance >= right && value + tolerance >= up && value + tolerance >= down) {
                candidates.push({ index, score: value });
            }
        }
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates.slice(0, Math.max(1, Math.round(toNumber(limit, candidates.length))));
}

function collectPeakAreas(scores, width, height, options, labelPrefix, source) {
    const total = width * height;
    const sensitivity = sanitizeAiHeightSensitivity(options.sensitivity);
    const maxAreas = clamp(Math.round(toNumber(options.maxAreas, 24)), 1, 48);
    const maxPoints = clamp(Math.round(toNumber(options.maxPointsPerArea, 128)), 12, 256);
    const groundHeightM = toNumber(options.groundHeightM, 0);
    const maxHeightM = Math.max(0, toNumber(options.maxHeightM, 12));
    const stats = quantiles(scores, [0.985, 0.94, 0.86, 0.74, 0.62, 0.5]);
    const seedFloor = Math.max(0.36, stats[2] || 0.6);
    const baseFloor = Math.max(0.2, stats[4] || 0.38);
    const drop = clamp(0.17 - (sensitivity - 1) * 0.028, 0.07, 0.17);
    const minPixels = Math.max(8, Math.round(total * clamp(0.0015 - (sensitivity - 1) * 0.00045, 0.0002, 0.0015)));
    const minArea = clamp(0.00034 - (sensitivity - 1) * 0.00009, 0.00006, 0.00034);
    const candidates = findLocalPeakCandidates(scores, width, height, seedFloor, maxAreas * 42);
    const claimed = new Uint8Array(total);
    const scratch = {
        visited: new Uint8Array(total),
        mark: new Uint8Array(total),
        queue: new Int32Array(total)
    };
    const areas = [];
    for (let candidateIndex = 0; candidateIndex < candidates.length && areas.length < maxAreas; candidateIndex += 1) {
        const candidate = candidates[candidateIndex];
        if (claimed[candidate.index]) continue;
        let threshold = Math.max(baseFloor, candidate.score - drop);
        let grown = growScoreComponent(scores, width, height, candidate.index, threshold, claimed, scratch);
        if (grown.pixels.length > total * 0.32 && threshold < candidate.score - 0.06) {
            clearMarkedPixels(scratch.mark, grown.pixels);
            threshold = Math.max(threshold, candidate.score - drop * 0.55);
            grown = growScoreComponent(scores, width, height, candidate.index, threshold, claimed, scratch);
        }
        if (grown.pixels.length < minPixels || grown.pixels.length > total * 0.42) {
            clearMarkedPixels(scratch.mark, grown.pixels);
            continue;
        }
        const polygon = buildPolygonFromComponent(grown.pixels, scratch.mark, width, height, maxPoints);
        const normalizedArea = polygonArea(polygon);
        if (polygon.length < 3 || normalizedArea < minArea || normalizedArea > 0.55) {
            clearMarkedPixels(scratch.mark, grown.pixels);
            continue;
        }
        const meanScore = grown.sumScore / grown.pixels.length;
        const peakScore = candidate.score;
        const altitudeRatio = clamp(0.18 + peakScore * 0.72 + Math.max(0, peakScore - meanScore) * 0.16, 0, 1);
        const altitudeM = groundHeightM + Math.round(maxHeightM * altitudeRatio * 2) / 2;
        const confidence = clamp(0.48 + peakScore * 0.32 + Math.min(0.12, grown.pixels.length / total) + Math.max(0, peakScore - threshold) * 0.18, 0.08, 0.97);
        areas.push({
            points: polygon,
            altitudeM: Math.round(altitudeM * 10) / 10,
            label: labelPrefix + ' ' + (altitudeM >= 0 ? '+' : '') + (Math.round(altitudeM * 10) / 10) + ' m',
            confidence: Math.round(confidence * 100) / 100,
            centroid: {
                x: Math.round((grown.sumX / grown.pixels.length) / width * 10000) / 10000,
                y: Math.round((grown.sumY / grown.pixels.length) / height * 10000) / 10000
            },
            source,
            score: Math.round(peakScore * 1000) / 1000,
            pixelCount: grown.pixels.length
        });
        grown.pixels.forEach((pixel) => {
            claimed[pixel] = 1;
            scratch.mark[pixel] = 0;
        });
    }
    return areas;
}

function pixelBounds(pixels, width) {
    const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    (Array.isArray(pixels) ? pixels : []).forEach((pixel) => {
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        bounds.minX = Math.min(bounds.minX, x);
        bounds.minY = Math.min(bounds.minY, y);
        bounds.maxX = Math.max(bounds.maxX, x);
        bounds.maxY = Math.max(bounds.maxY, y);
    });
    if (!Number.isFinite(bounds.minX)) {
        bounds.minX = 0;
        bounds.minY = 0;
        bounds.maxX = 0;
        bounds.maxY = 0;
    }
    return bounds;
}

function buildBoxPolygonFromPixelBounds(bounds, width, height) {
    if (!bounds || width <= 0 || height <= 0) return [];
    return [
        { x: Math.round(clamp(bounds.minX / width, 0, 1) * 10000) / 10000, y: Math.round(clamp(bounds.minY / height, 0, 1) * 10000) / 10000 },
        { x: Math.round(clamp((bounds.maxX + 1) / width, 0, 1) * 10000) / 10000, y: Math.round(clamp(bounds.minY / height, 0, 1) * 10000) / 10000 },
        { x: Math.round(clamp((bounds.maxX + 1) / width, 0, 1) * 10000) / 10000, y: Math.round(clamp((bounds.maxY + 1) / height, 0, 1) * 10000) / 10000 },
        { x: Math.round(clamp(bounds.minX / width, 0, 1) * 10000) / 10000, y: Math.round(clamp((bounds.maxY + 1) / height, 0, 1) * 10000) / 10000 }
    ];
}

function roundNorm(value) {
    return Math.round(clamp(value, 0, 1) * 10000) / 10000;
}

function expandNormalizedBounds(bounds, amount) {
    const pad = clamp(toNumber(amount, 0), 0, 0.2);
    return {
        minX: clamp((bounds && bounds.minX || 0) - pad, 0, 1),
        minY: clamp((bounds && bounds.minY || 0) - pad, 0, 1),
        maxX: clamp((bounds && bounds.maxX || 1) + pad, 0, 1),
        maxY: clamp((bounds && bounds.maxY || 1) + pad, 0, 1)
    };
}

function isPointInsideBounds(point, bounds) {
    return !!point && !!bounds &&
        point.x >= bounds.minX && point.x <= bounds.maxX &&
        point.y >= bounds.minY && point.y <= bounds.maxY;
}

function formatSignedMeters(value) {
    const rounded = Math.round(toNumber(value, 0) * 10) / 10;
    return (rounded >= 0 ? '+' : '') + rounded + ' m';
}

function getSamRoofPointLimit(area) {
    const normalizedArea = Math.max(0, toNumber(area, 0));
    if (normalizedArea < 0.0009) return 24;
    if (normalizedArea < 0.0045) return 36;
    if (normalizedArea < 0.02) return 48;
    return 64;
}

function normalizeDetectorLabel(label) {
    return String(label || '').trim().toLowerCase().replace(/\.+$/, '');
}

function titleCaseFeatureLabel(label) {
    const normalized = normalizeDetectorLabel(label).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!normalized) return 'Feature';
    return normalized.split(' ').map((part) => {
        return part ? part.charAt(0).toUpperCase() + part.slice(1) : '';
    }).join(' ');
}

function isElevatedDetectorLabel(label) {
    const normalized = normalizeDetectorLabel(label);
    return ELEVATED_FEATURE_LABELS.some((candidate) => normalizeDetectorLabel(candidate) === normalized);
}

function isGroundDetectorLabel(label) {
    const normalized = normalizeDetectorLabel(label);
    return GROUND_FEATURE_LABELS.some((candidate) => normalizeDetectorLabel(candidate) === normalized);
}

function getSemanticTerrainClassMap() {
    return SEMANTIC_TERRAIN_CLASS_DEFS.map((entry, index) => ({
        index: index + 1,
        id: entry.id,
        label: entry.label,
        category: entry.category,
        ratio: entry.ratio
    }));
}

function getSemanticTerrainDetectorLabels() {
    const output = [];
    const seen = new Set();
    SEMANTIC_TERRAIN_CLASS_DEFS.forEach((entry) => {
        (Array.isArray(entry.labels) ? entry.labels : []).forEach((label) => {
            const normalized = normalizeDetectorLabel(label);
            if (!normalized || seen.has(normalized)) return;
            seen.add(normalized);
            output.push(label);
        });
    });
    return output;
}

function getSemanticTerrainClassForLabel(label) {
    const normalized = normalizeDetectorLabel(label);
    if (!normalized) return null;
    for (let index = 0; index < SEMANTIC_TERRAIN_CLASS_DEFS.length; index += 1) {
        const entry = SEMANTIC_TERRAIN_CLASS_DEFS[index];
        const labels = Array.isArray(entry.labels) ? entry.labels : [];
        if (labels.some((candidate) => normalizeDetectorLabel(candidate) === normalized)) {
            return Object.assign({ index: index + 1 }, entry);
        }
    }
    return null;
}

function getSemanticTerrainClassById(id) {
    const normalized = String(id || '').trim().toLowerCase();
    for (let index = 0; index < SEMANTIC_TERRAIN_CLASS_DEFS.length; index += 1) {
        const entry = SEMANTIC_TERRAIN_CLASS_DEFS[index];
        if (String(entry.id || '').trim().toLowerCase() === normalized) {
            return Object.assign({ index: index + 1 }, entry);
        }
    }
    return null;
}

function formatSemanticTerrainClassSummary(counts) {
    const parts = [];
    SEMANTIC_TERRAIN_CLASS_DEFS.forEach((entry) => {
        const count = Math.max(0, Math.round(toNumber(counts && counts[entry.id], 0)));
        if (count) parts.push(entry.id + ' ' + count);
    });
    return parts.join(', ');
}

function isRoadTolerantFeature(label) {
    const normalized = normalizeDetectorLabel(label);
    return normalized === 'bridge' ||
        normalized === 'stairs' ||
        normalized === 'raised platform' ||
        normalized === 'platform' ||
        normalized === 'dock' ||
        normalized === 'pier' ||
        normalized === 'walkway' ||
        normalized === 'balcony' ||
        normalized === 'ledge' ||
        normalized === 'terrace';
}

function buildBoxPolygonFromNormalizedBounds(bounds) {
    if (!bounds) return [];
    return [
        { x: roundNorm(bounds.minX), y: roundNorm(bounds.minY) },
        { x: roundNorm(bounds.maxX), y: roundNorm(bounds.minY) },
        { x: roundNorm(bounds.maxX), y: roundNorm(bounds.maxY) },
        { x: roundNorm(bounds.minX), y: roundNorm(bounds.maxY) }
    ];
}

function sampleFieldMeanInBounds(field, width, height, bounds) {
    if (!field || !field.length || !bounds || !width || !height) return 0;
    const minX = clamp(Math.floor(bounds.minX * width), 0, width - 1);
    const minY = clamp(Math.floor(bounds.minY * height), 0, height - 1);
    const maxX = clamp(Math.ceil(bounds.maxX * width), minX + 1, width);
    const maxY = clamp(Math.ceil(bounds.maxY * height), minY + 1, height);
    let sum = 0;
    let count = 0;
    for (let y = minY; y < maxY; y += 1) {
        for (let x = minX; x < maxX; x += 1) {
            const index = y * width + x;
            sum += field && index < field.length ? clamp(field[index], 0, 1) : 0;
            count += 1;
        }
    }
    return count ? sum / count : 0;
}

function sampleFeatureStatsForBounds(bounds, features, width, height) {
    return {
        meanRoof: sampleFieldMeanInBounds(features && features.roof, width, height, bounds),
        meanStructure: sampleFieldMeanInBounds(features && features.structure, width, height, bounds),
        meanRoad: sampleFieldMeanInBounds(features && features.road, width, height, bounds),
        meanShadow: sampleFieldMeanInBounds(features && features.shadow, width, height, bounds),
        meanPerspective: sampleFieldMeanInBounds(features && features.perspectiveField, width, height, bounds),
        meanPerspectiveGround: sampleFieldMeanInBounds(features && features.perspectiveGround, width, height, bounds)
    };
}

function axisTilePositions(length, tileSize, maxPositions) {
    const safeLength = Math.max(1, Math.round(toNumber(length, 1)));
    const safeTile = clamp(Math.round(toNumber(tileSize, safeLength)), 1, safeLength);
    const limit = Math.max(2, Math.min(12, Math.round(toNumber(maxPositions, 4))));
    if (safeLength <= safeTile * 1.08) return [0];
    const step = Math.max(1, Math.round(safeTile * 0.62));
    const positions = [];
    for (let position = 0; position < safeLength - safeTile; position += step) {
        positions.push(position);
        if (positions.length >= limit - 1) break;
    }
    positions.push(safeLength - safeTile);
    const unique = [];
    positions.forEach((position) => {
        const clamped = clamp(Math.round(position), 0, safeLength - safeTile);
        if (unique.indexOf(clamped) === -1) unique.push(clamped);
    });
    return unique;
}

async function buildDetectorTileInputs(pixels, fullImageUrl, qualityMode) {
    const mode = sanitizeQualityMode(qualityMode);
    const width = Math.max(1, Math.round(toNumber(pixels && pixels.width, 1)));
    const height = Math.max(1, Math.round(toNumber(pixels && pixels.height, 1)));
    const tiles = [{
        url: fullImageUrl,
        revoke: false,
        kind: 'full',
        left: 0,
        top: 0,
        width,
        height,
        normX: 0,
        normY: 0,
        normW: 1,
        normH: 1
    }];
    const shortest = Math.min(width, height);
    if (shortest < 360) return tiles;
    const tileLimit = mode === 'ultra' ? 32 : mode === 'large' ? 16 : 11;
    const seen = new Set();
    async function addTile(kind, left, top, tileSize) {
        if (tiles.length >= tileLimit) return false;
        const tileWidth = Math.min(tileSize, width - left);
        const tileHeight = Math.min(tileSize, height - top);
        if (tileWidth >= width * 0.94 && tileHeight >= height * 0.94) return true;
        const key = [Math.round(left), Math.round(top), Math.round(tileWidth), Math.round(tileHeight)].join(':');
        if (seen.has(key)) return true;
        seen.add(key);
        const url = await pixelsRegionToObjectUrl(pixels, left, top, tileWidth, tileHeight);
        tiles.push({
            url,
            revoke: true,
            kind,
            left,
            top,
            width: tileWidth,
            height: tileHeight,
            normX: left / width,
            normY: top / height,
            normW: tileWidth / width,
            normH: tileHeight / height
        });
        return tiles.length < tileLimit;
    }
    const passes = mode === 'ultra'
        ? [
            {
                kind: 'tile',
                size: Math.min(shortest, Math.max(384, Math.min(640, Math.round(shortest * 0.48)))),
                positions: 5
            },
            {
                kind: 'detail-tile',
                size: Math.min(shortest, Math.max(224, Math.min(360, Math.round(shortest * 0.28)))),
                positions: 7
            }
        ]
        : [{
            kind: 'tile',
            size: mode === 'large'
                ? Math.min(shortest, Math.max(256, Math.min(384, Math.round(shortest * 0.55))))
                : Math.min(shortest, Math.max(256, Math.min(448, Math.round(shortest * 0.68)))),
            positions: 4
        }];
    for (let passIndex = 0; passIndex < passes.length; passIndex += 1) {
        const pass = passes[passIndex];
        const xPositions = axisTilePositions(width, pass.size, pass.positions);
        const yPositions = axisTilePositions(height, pass.size, pass.positions);
        for (let yIndex = 0; yIndex < yPositions.length; yIndex += 1) {
            for (let xIndex = 0; xIndex < xPositions.length; xIndex += 1) {
                const keepGoing = await addTile(pass.kind, xPositions[xIndex], yPositions[yIndex], pass.size);
                if (!keepGoing) return tiles;
            }
        }
    }
    return tiles;
}

function mapDetectorBoxToNormalizedBounds(box, tile) {
    if (!box || !tile) return null;
    let xmin = toNumber(box.xmin !== undefined ? box.xmin : box.x1 !== undefined ? box.x1 : box.left, 0);
    let ymin = toNumber(box.ymin !== undefined ? box.ymin : box.y1 !== undefined ? box.y1 : box.top, 0);
    let xmax = toNumber(box.xmax !== undefined ? box.xmax : box.x2 !== undefined ? box.x2 : box.right, 0);
    let ymax = toNumber(box.ymax !== undefined ? box.ymax : box.y2 !== undefined ? box.y2 : box.bottom, 0);
    const looksNormalized = Math.max(Math.abs(xmin), Math.abs(ymin), Math.abs(xmax), Math.abs(ymax)) <= 1.5;
    if (looksNormalized) {
        xmin *= tile.width;
        xmax *= tile.width;
        ymin *= tile.height;
        ymax *= tile.height;
    }
    if (xmax < xmin) {
        const temp = xmin;
        xmin = xmax;
        xmax = temp;
    }
    if (ymax < ymin) {
        const temp = ymin;
        ymin = ymax;
        ymax = temp;
    }
    const minX = tile.normX + clamp(xmin / Math.max(1, tile.width), 0, 1) * tile.normW;
    const maxX = tile.normX + clamp(xmax / Math.max(1, tile.width), 0, 1) * tile.normW;
    const minY = tile.normY + clamp(ymin / Math.max(1, tile.height), 0, 1) * tile.normH;
    const maxY = tile.normY + clamp(ymax / Math.max(1, tile.height), 0, 1) * tile.normH;
    const bounds = {
        minX: clamp(Math.min(minX, maxX), 0, 1),
        minY: clamp(Math.min(minY, maxY), 0, 1),
        maxX: clamp(Math.max(minX, maxX), 0, 1),
        maxY: clamp(Math.max(minY, maxY), 0, 1)
    };
    if (boundsArea(bounds) <= 0.00001) return null;
    return bounds;
}

function flattenDetectorOutput(output) {
    if (!Array.isArray(output)) return [];
    if (!output.length) return [];
    if (output[0] && Array.isArray(output[0].scores) && Array.isArray(output[0].boxes)) {
        const grouped = output[0];
        return grouped.boxes.map((box, index) => ({
            box: Array.isArray(box) ? { xmin: box[0], ymin: box[1], xmax: box[2], ymax: box[3] } : box,
            score: grouped.scores[index],
            label: grouped.labels && grouped.labels[index]
        }));
    }
    return output;
}

function normalizeDetectorDetections(output, tile, elevatedThreshold, groundThreshold) {
    const minElevated = clamp(toNumber(elevatedThreshold, tile && tile.kind === 'tile' ? 0.1 : 0.12), 0.03, 0.5);
    const minGround = clamp(toNumber(groundThreshold, 0.12), 0.03, 0.5);
    const elevated = [];
    const ground = [];
    flattenDetectorOutput(output).forEach((entry) => {
        const label = normalizeDetectorLabel(entry && entry.label);
        const score = clamp(toNumber(entry && entry.score, 0), 0, 1);
        const bounds = mapDetectorBoxToNormalizedBounds(entry && entry.box, tile);
        if (!label || !bounds || score < Math.min(minElevated, minGround)) return;
        const detection = { label, score, bounds, tileKind: tile && tile.kind || 'full' };
        if (isGroundDetectorLabel(label)) {
            if (score >= minGround) ground.push(detection);
        } else if (isElevatedDetectorLabel(label)) {
            if (score >= minElevated) elevated.push(detection);
        }
    });
    return { elevated, ground };
}

function getDetectorThresholds(qualityMode, tile) {
    const mode = sanitizeQualityMode(qualityMode);
    const kind = String(tile && tile.kind || 'full');
    if (mode === 'ultra') {
        return {
            elevated: kind === 'full' ? 0.08 : kind === 'detail-tile' ? 0.055 : 0.06,
            ground: kind === 'full' ? 0.09 : 0.075
        };
    }
    if (mode === 'large') {
        return {
            elevated: kind === 'full' ? 0.1 : 0.08,
            ground: 0.1
        };
    }
    return {
        elevated: kind === 'full' ? 0.12 : 0.1,
        ground: 0.12
    };
}

function detectorBoxOverlap(a, b) {
    if (!a || !b) return 0;
    const minX = Math.max(a.minX, b.minX);
    const minY = Math.max(a.minY, b.minY);
    const maxX = Math.min(a.maxX, b.maxX);
    const maxY = Math.min(a.maxY, b.maxY);
    const intersection = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
    const areaA = boundsArea(a);
    const areaB = boundsArea(b);
    const union = Math.max(0.000001, areaA + areaB - intersection);
    return intersection / union;
}

function isSuppressedByGroundDetection(detection, groundDetections, stats) {
    const label = detection && detection.label || '';
    if (isRoadTolerantFeature(label)) return false;
    if (stats && stats.meanRoad > 0.72 && Math.max(stats.meanStructure, stats.meanRoof) < 0.38) return true;
    for (let index = 0; index < groundDetections.length; index += 1) {
        const ground = groundDetections[index];
        if (ground.score < Math.max(0.16, detection.score * 0.82)) continue;
        const overlap = detectorBoxOverlap(detection.bounds, ground.bounds);
        if (overlap > 0.5 || boundsOverlapRatio(detection.bounds, ground.bounds) > 0.72) return true;
    }
    return false;
}

function sampleDepthMeanInBounds(depthScores, width, height, bounds) {
    return sampleFieldMeanInBounds(depthScores, width, height, bounds);
}

function estimateDetectorFeatureAltitudeM(detection, context, stats) {
    const groundHeightM = toNumber(context && context.groundHeightM, 0);
    const maxHeightM = Math.max(0, toNumber(context && context.maxHeightM, 12));
    const terrainMean = sampleFieldMeanInBounds(context && context.terrainField, context.width, context.height, detection.bounds);
    const depthMean = sampleDepthMeanInBounds(context && context.depthScores, context.width, context.height, detection.bounds);
    const perspectiveMean = sampleFieldMeanInBounds(context && context.perspective && context.perspective.field, context.width, context.height, detection.bounds);
    const label = normalizeDetectorLabel(detection && detection.label);
    let base = 0.48;
    if (label === 'tower' || label === 'gatehouse') base = 0.72;
    else if (label === 'building' || label === 'house' || label === 'hut' || label === 'cabin' || label === 'roof' || label === 'rooftop' || label === 'building footprint') base = 0.56;
    else if (label === 'bridge' || label === 'raised platform' || label === 'platform' || label === 'dock' || label === 'pier' || label === 'walkway' || label === 'balcony' || label === 'ledge' || label === 'terrace') base = 0.48;
    else if (label === 'wall' || label === 'stone wall' || label === 'city wall' || label === 'stairs' || label === 'ruins') base = 0.42;
    else if (label === 'cliff' || label === 'cliff edge' || label === 'large rock' || label === 'boulder' || label === 'rock outcrop') base = 0.5;
    const featureSignal = Math.max(toNumber(stats && stats.meanRoof, 0), toNumber(stats && stats.meanStructure, 0));
    const ratio = clamp(base * 0.44 + terrainMean * 0.18 + depthMean * 0.15 + featureSignal * 0.1 + detection.score * 0.12 + perspectiveMean * 0.2, 0.22, 0.95);
    return Math.round((groundHeightM + maxHeightM * ratio) * 2) / 2;
}

function buildDetectorFeatureArea(detection, context, groundDetections) {
    const rawArea = boundsArea(detection && detection.bounds);
    if (rawArea < 0.000035 || rawArea > 0.24) return { area: null, suppressed: false };
    const pad = clamp(Math.sqrt(rawArea) * 0.045, 0.0015, 0.018);
    const bounds = expandNormalizedBounds(detection.bounds, pad);
    const stats = sampleFeatureStatsForBounds(bounds, context && context.imageFeatures, context.width, context.height);
    if (isSuppressedByGroundDetection(detection, groundDetections, stats)) return { area: null, suppressed: true };
    if (!isRoadTolerantFeature(detection && detection.label) && stats.meanPerspectiveGround > 0.58 && stats.meanPerspective < 0.32 && Math.max(stats.meanStructure, stats.meanRoof) < 0.46) {
        return { area: null, suppressed: true };
    }
    const boxWidth = Math.max(0.0001, bounds.maxX - bounds.minX);
    const boxHeight = Math.max(0.0001, bounds.maxY - bounds.minY);
    const aspect = Math.max(boxWidth / boxHeight, boxHeight / boxWidth);
    if (aspect > 9.5 || rawArea > 0.09 && aspect > 5.2) return { area: null, suppressed: false };
    const altitudeM = estimateDetectorFeatureAltitudeM(detection, context, stats);
    const featureSignal = Math.max(stats.meanRoof, stats.meanStructure);
    const confidence = clamp(detection.score * 0.54 + featureSignal * 0.2 + (1 - Math.min(1, Math.max(0, aspect - 1) / 7)) * 0.08 + sampleFieldMeanInBounds(context && context.terrainField, context.width, context.height, bounds) * 0.11 + stats.meanPerspective * 0.16 - stats.meanRoad * 0.1 - stats.meanPerspectiveGround * 0.08, 0.08, 0.96);
    const label = titleCaseFeatureLabel(detection.label);
    return {
        area: {
            points: buildBoxPolygonFromNormalizedBounds(bounds),
            altitudeM: Math.round(altitudeM * 10) / 10,
            label: 'AI ' + label + ' ' + formatSignedMeters(altitudeM),
            confidence: Math.round(confidence * 100) / 100,
            centroid: {
                x: roundNorm((bounds.minX + bounds.maxX) / 2),
                y: roundNorm((bounds.minY + bounds.maxY) / 2)
            },
            source: 'detector-feature-candidate',
            featureLabel: normalizeDetectorLabel(detection.label),
            score: Math.round(detection.score * 1000) / 1000,
            pixelCount: Math.round(boundsArea(bounds) * context.width * context.height)
        },
        suppressed: false
    };
}

function getCandidateSplitGrid(bounds) {
    const width = Math.max(0.0001, bounds.maxX - bounds.minX);
    const height = Math.max(0.0001, bounds.maxY - bounds.minY);
    const area = boundsArea(bounds);
    let columns = width > height * 1.45 ? 3 : 2;
    let rows = height > width * 1.45 ? 3 : 2;
    if (area > 0.075 && columns === 2 && rows === 2) {
        if (width >= height) columns = 3;
        else rows = 3;
    }
    return { columns, rows };
}

function splitLargeFeatureCandidate(candidate, context) {
    const qualityMode = sanitizeQualityMode(context && context.qualityMode);
    const source = String(candidate && candidate.source || '');
    if (qualityMode !== 'ultra' || source !== 'detector-feature-candidate') return [candidate];
    const bounds = polygonBounds(candidate && candidate.points);
    const rawArea = boundsArea(bounds);
    const boxWidth = Math.max(0.0001, bounds.maxX - bounds.minX);
    const boxHeight = Math.max(0.0001, bounds.maxY - bounds.minY);
    const aspect = Math.max(boxWidth / boxHeight, boxHeight / boxWidth);
    if (rawArea < 0.012 && aspect < 2.6) return [candidate];
    const grid = getCandidateSplitGrid(bounds);
    const cells = [];
    for (let row = 0; row < grid.rows; row += 1) {
        for (let column = 0; column < grid.columns; column += 1) {
            const cellBounds = {
                minX: bounds.minX + boxWidth * (column / grid.columns),
                maxX: bounds.minX + boxWidth * ((column + 1) / grid.columns),
                minY: bounds.minY + boxHeight * (row / grid.rows),
                maxY: bounds.minY + boxHeight * ((row + 1) / grid.rows)
            };
            const cellArea = boundsArea(cellBounds);
            if (cellArea < 0.000035) continue;
            const stats = sampleFeatureStatsForBounds(cellBounds, context && context.imageFeatures, context && context.width, context && context.height);
            const featureSignal = Math.max(stats.meanRoof, stats.meanStructure);
            const featureLabel = normalizeDetectorLabel(candidate && candidate.featureLabel);
            if (!isRoadTolerantFeature(featureLabel) && stats.meanRoad > 0.68 && featureSignal < 0.42) continue;
            if (featureSignal < 0.2 && toNumber(candidate && candidate.confidence, 0) < 0.5) continue;
            const confidence = clamp(toNumber(candidate && candidate.confidence, 0.5) * 0.68 + featureSignal * 0.24 - stats.meanRoad * 0.08 + 0.04, 0.08, 0.9);
            const altitudeM = Math.round(toNumber(candidate && candidate.altitudeM, 0) * 10) / 10;
            cells.push({
                points: buildBoxPolygonFromNormalizedBounds(cellBounds),
                altitudeM,
                label: String(candidate && candidate.label || 'AI Feature').replace(/^AI\s+/, 'AI Split '),
                confidence: Math.round(confidence * 100) / 100,
                centroid: {
                    x: roundNorm((cellBounds.minX + cellBounds.maxX) / 2),
                    y: roundNorm((cellBounds.minY + cellBounds.maxY) / 2)
                },
                source: 'detector-feature-split',
                featureLabel,
                score: Math.round(toNumber(candidate && candidate.score, confidence) * 1000) / 1000,
                pixelCount: Math.round(cellArea * Math.max(1, toNumber(context && context.width, 1)) * Math.max(1, toNumber(context && context.height, 1)))
            });
        }
    }
    const splitLimit = rawArea > 0.07 ? 6 : 4;
    const splits = mergeDetectorFeatureCandidates(cells, splitLimit);
    return splits.length >= 2 ? splits : [candidate];
}

function expandFeatureCandidatesForRecall(candidates, context, maxAreas) {
    const qualityMode = sanitizeQualityMode(context && context.qualityMode);
    if (qualityMode !== 'ultra') return mergeDetectorFeatureCandidates(candidates, maxAreas);
    const expanded = [];
    (Array.isArray(candidates) ? candidates : []).forEach((candidate) => {
        splitLargeFeatureCandidate(candidate, context).forEach((area) => {
            if (area) expanded.push(area);
        });
    });
    return mergeDetectorFeatureCandidates(expanded, maxAreas);
}

function buildUltraRecallFeatureAreas(context, options) {
    if (sanitizeQualityMode(context && context.qualityMode) !== 'ultra') return [];
    const width = Math.max(1, Math.round(toNumber(context && context.width, 1)));
    const height = Math.max(1, Math.round(toNumber(context && context.height, 1)));
    const imageFeatures = context && context.imageFeatures || {};
    if (!imageFeatures.structure || !imageFeatures.roof) return [];
    const structureRoof = blendScoreFields(imageFeatures.structure, imageFeatures.roof, 0.34);
    const recallBase = imageFeatures.perspectiveField
        ? blendScoreFields(structureRoof, imageFeatures.perspectiveField, 0.24)
        : structureRoof;
    const recallField = suppressScoreField(
        blendScoreFields(recallBase, context && context.terrainField, 0.18),
        combineMaskFields(combineMaskFields(imageFeatures.road, imageFeatures.perspectiveGround, 0.72), imageFeatures.shadow, 0.42),
        0.16
    );
    const recallOptions = Object.assign({}, options || {}, {
        maxAreas: Math.max(12, Math.ceil(toNumber(options && options.maxAreas, 24))),
        maxAreasCap: 48,
        maxPointsPerArea: Math.min(40, Math.max(16, Math.round(toNumber(options && options.maxPointsPerArea, 40)))),
        excludeMask: combineMaskFields(combineMaskFields(imageFeatures.road, imageFeatures.perspectiveGround, 0.68), imageFeatures.shadow, 0.36)
    });
    return collectSemanticAreas(recallField, width, height, recallOptions, 'AI Map Feature', 'depth-model-feature-recall').map((area) => {
        return Object.assign({ featureLabel: 'feature' }, area, {
            confidence: Math.round(Math.min(0.7, clamp(toNumber(area && area.confidence, 0.42), 0, 1) * 0.86) * 100) / 100
        });
    });
}

function mergeDetectorFeatureCandidates(candidates, maxAreas) {
    const sorted = (Array.isArray(candidates) ? candidates : []).slice().sort((a, b) => {
        if (b.confidence !== a.confidence) return b.confidence - a.confidence;
        return b.pixelCount - a.pixelCount;
    });
    const merged = [];
    sorted.forEach((candidate) => {
        if (!candidate || !Array.isArray(candidate.points) || candidate.points.length < 3) return;
        if (isDuplicateArea(candidate, merged)) return;
        merged.push(candidate);
    });
    return merged.slice(0, Math.max(1, Math.round(toNumber(maxAreas, 24))));
}

async function detectElevatedFeatureAreas(detectorPixels, fullImageUrl, context, requestId) {
    const loaded = await loadFeatureDetector(requestId);
    const qualityMode = sanitizeQualityMode(context && context.qualityMode);
    const labels = ELEVATED_FEATURE_LABELS.concat(GROUND_FEATURE_LABELS);
    const tiles = await buildDetectorTileInputs(detectorPixels, fullImageUrl, qualityMode);
    const elevatedDetections = [];
    const groundDetections = [];
    let tileFailures = 0;
    try {
        for (let index = 0; index < tiles.length; index += 1) {
            const tile = tiles[index];
            postProgress(requestId, 'Detecting elevated map features ' + (index + 1) + '/' + tiles.length);
            try {
                const thresholds = getDetectorThresholds(qualityMode, tile);
                const output = await loaded.detector(tile.url, labels, { threshold: thresholds.elevated });
                const normalized = normalizeDetectorDetections(output, tile, thresholds.elevated, thresholds.ground);
                elevatedDetections.push.apply(elevatedDetections, normalized.elevated);
                groundDetections.push.apply(groundDetections, normalized.ground);
            } catch (error) {
                tileFailures += 1;
            }
        }
    } finally {
        tiles.forEach((tile) => {
            if (!tile.revoke) return;
            try {
                URL.revokeObjectURL(tile.url);
            } catch (error) {
            }
        });
    }
    const areas = [];
    let suppressedGround = 0;
    elevatedDetections.forEach((detection) => {
        const built = buildDetectorFeatureArea(detection, context, groundDetections);
        if (built.suppressed) suppressedGround += 1;
        if (built.area) areas.push(built.area);
    });
    const maxAreas = Math.max(8, Math.min(qualityMode === 'ultra' ? 96 : qualityMode === 'large' ? 64 : 48, Math.round(toNumber(context && context.maxAreas, 24))));
    return {
        areas: mergeDetectorFeatureCandidates(areas, maxAreas),
        backend: loaded.backend,
        modelId: loaded.modelId,
        detectorCandidates: elevatedDetections.length,
        suppressedGround,
        tileCount: tiles.length,
        tileFailures,
        warnings: tileFailures ? ['Some feature detector tiles failed.'] : []
    };
}

function getSemanticDetectorThreshold(tile) {
    const kind = String(tile && tile.kind || 'full');
    if (kind === 'detail-tile') return 0.025;
    if (kind === 'tile') return 0.03;
    return 0.035;
}

function normalizeSemanticDetectorDetections(output, tile, threshold) {
    const minimum = clamp(toNumber(threshold, 0.085), 0.025, 0.45);
    const detections = [];
    flattenDetectorOutput(output).forEach((entry) => {
        const label = normalizeDetectorLabel(entry && entry.label);
        const semanticClass = getSemanticTerrainClassForLabel(label);
        const score = clamp(toNumber(entry && entry.score, 0), 0, 1);
        const bounds = mapDetectorBoxToNormalizedBounds(entry && entry.box, tile);
        if (!semanticClass || !bounds || score < minimum) return;
        detections.push({
            label,
            score,
            bounds,
            tileKind: tile && tile.kind || 'full',
            semanticClassId: semanticClass.id,
            semanticClassIndex: semanticClass.index,
            semanticClassLabel: semanticClass.label,
            semanticCategory: semanticClass.category,
            semanticRatio: semanticClass.ratio
        });
    });
    return detections;
}

async function detectSemanticTerrainDetections(detectorPixels, fullImageUrl, context, requestId) {
    const loaded = await loadFeatureDetector(requestId);
    const labels = getSemanticTerrainDetectorLabels();
    const tiles = await buildDetectorTileInputs(detectorPixels, fullImageUrl, 'ultra');
    const detections = [];
    let tileFailures = 0;
    try {
        for (let index = 0; index < tiles.length; index += 1) {
            const tile = tiles[index];
            postProgress(requestId, 'Identifying terrain classes ' + (index + 1) + '/' + tiles.length);
            try {
                const threshold = getSemanticDetectorThreshold(tile);
                const output = await loaded.detector(tile.url, labels, { threshold });
                detections.push.apply(detections, normalizeSemanticDetectorDetections(output, tile, threshold));
            } catch (error) {
                tileFailures += 1;
            }
        }
    } finally {
        tiles.forEach((tile) => {
            if (!tile.revoke) return;
            try {
                URL.revokeObjectURL(tile.url);
            } catch (error) {
            }
        });
    }
    const byClass = {};
    detections.forEach((detection) => {
        const id = detection.semanticClassId || 'unknown';
        byClass[id] = (byClass[id] || 0) + 1;
    });
    return {
        detections: detections.sort((a, b) => toNumber(b.score, 0) - toNumber(a.score, 0)),
        backend: loaded.backend,
        modelId: loaded.modelId,
        tileCount: tiles.length,
        tileFailures,
        byClass,
        warnings: tileFailures ? ['Some semantic detector tiles failed.'] : []
    };
}

function estimateSemanticTerrainAltitudeM(detection, context, bounds) {
    const groundHeightM = toNumber(context && context.groundHeightM, 0);
    const maxHeightM = Math.max(0.5, Math.abs(toNumber(context && context.maxHeightM, 12) - groundHeightM));
    const depthMean = sampleDepthMeanInBounds(context && context.depthScores, context && context.width, context && context.height, bounds);
    const outsideDepth = getTerrainFusionOutsideDepth(context && context.extracted, bounds);
    const rawRatio = clamp(depthMean * 0.86 + Math.max(0, depthMean - outsideDepth) * 0.6, 0, 1);
    const semanticRatio = toNumber(detection && detection.semanticRatio, 0.45);
    if (String(detection && detection.semanticCategory || '') === 'negative') {
        const depressionSignal = clamp(Math.max(0, outsideDepth - depthMean) / 0.11, 0, 1);
        const ratio = clamp(Math.abs(semanticRatio) * 0.64 + depressionSignal * 0.36, 0.12, 1);
        return Math.round((groundHeightM - maxHeightM * ratio) * 10) / 10;
    }
    const ratio = clamp(semanticRatio * 0.56 + rawRatio * 0.32 + toNumber(detection && detection.score, 0) * 0.12, 0.08, 1);
    return Math.round((groundHeightM + maxHeightM * ratio) * 10) / 10;
}

function buildSemanticTerrainCandidate(detection, context, ignoreDetections) {
    if (!detection || !detection.bounds) return null;
    const category = String(detection.semanticCategory || '').trim();
    const rawArea = boundsArea(detection.bounds);
    if (rawArea < 0.000025 || rawArea > (category === 'ignore' ? 0.82 : 0.32)) return null;
    const pad = category === 'ignore'
        ? clamp(Math.sqrt(rawArea) * 0.025, 0.001, 0.012)
        : clamp(Math.sqrt(rawArea) * 0.055, 0.0015, 0.02);
    const bounds = expandNormalizedBounds(detection.bounds, pad);
    const edgeTouch = (bounds.minX <= 0.004 ? 1 : 0) + (bounds.maxX >= 0.996 ? 1 : 0) + (bounds.minY <= 0.004 ? 1 : 0) + (bounds.maxY >= 0.996 ? 1 : 0);
    if ((category === 'positive' || category === 'negative') && edgeTouch >= 2 && rawArea > 0.04 && detection.score < 0.74) return null;
    const stats = sampleFeatureStatsForBounds(bounds, context && context.imageFeatures, context && context.width, context && context.height);
    if (category === 'positive') {
        for (let index = 0; index < ignoreDetections.length; index += 1) {
            const ignored = ignoreDetections[index];
            if (ignored.score < Math.max(0.1, detection.score * 0.78)) continue;
            const overlap = detectorBoxOverlap(bounds, ignored.bounds);
            if (overlap > 0.45 || boundsOverlapRatio(bounds, ignored.bounds) > 0.68) return null;
        }
        if (!isRoadTolerantFeature(detection.label) && stats.meanRoad > 0.66 && Math.max(stats.meanStructure, stats.meanRoof) < 0.4 && detection.score < 0.74) return null;
    }
    const altitudeM = estimateSemanticTerrainAltitudeM(detection, context, bounds);
    const depthMean = sampleDepthMeanInBounds(context && context.depthScores, context && context.width, context && context.height, bounds);
    const outsideDepth = getTerrainFusionOutsideDepth(context && context.extracted, bounds);
    const depthSupport = category === 'negative'
        ? clamp(Math.max(0, outsideDepth - depthMean) / 0.09, 0, 1)
        : clamp(Math.max(0, depthMean - outsideDepth) / 0.09, 0, 1);
    const featureSignal = Math.max(stats.meanRoof, stats.meanStructure);
    const confidence = category === 'ignore' || category === 'boundary'
        ? clamp(detection.score * 0.82 + 0.1, 0.08, 0.98)
        : clamp(detection.score * 0.52 + depthSupport * 0.22 + featureSignal * 0.14 + (1 - stats.meanRoad) * 0.06 + 0.04, 0.08, 0.98);
    const center = {
        x: roundNorm((bounds.minX + bounds.maxX) / 2),
        y: roundNorm((bounds.minY + bounds.maxY) / 2),
        label: 1
    };
    const promptBox = expandNormalizedBounds(bounds, category === 'negative' ? 0.06 : 0.045);
    return {
        points: buildBoxPolygonFromNormalizedBounds(bounds),
        altitudeM,
        label: 'Semantic ' + (detection.semanticClassLabel || titleCaseFeatureLabel(detection.label)) + ' ' + formatSignedMeters(altitudeM),
        confidence: Math.round(confidence * 100) / 100,
        confidenceLabel: getTerrainFusionConfidenceLabel(confidence),
        terrainType: category === 'negative' ? 'depression' : 'positive',
        centroid: { x: center.x, y: center.y },
        source: 'semantic-terrain-detector',
        featureLabel: normalizeDetectorLabel(detection.label),
        semanticClassId: detection.semanticClassId,
        semanticClassIndex: detection.semanticClassIndex,
        semanticClassLabel: detection.semanticClassLabel,
        semanticCategory: category,
        score: Math.round(toNumber(detection.score, confidence) * 1000) / 1000,
        pixelCount: Math.round(boundsArea(bounds) * context.width * context.height),
        depthSupport: Math.round(depthSupport * 1000) / 1000,
        samPromptBox: promptBox,
        samPromptPoints: [center].concat(buildPromptNegativesAroundBounds(bounds, promptBox, center, 6))
    };
}

function findBestSemanticCandidateForArea(area, candidates) {
    if (!area || !Array.isArray(candidates) || !candidates.length) return null;
    const bounds = polygonBounds(area.points);
    let best = null;
    let bestScore = -Infinity;
    candidates.forEach((candidate) => {
        const candidateBounds = polygonBounds(candidate && candidate.points);
        const overlap = detectorBoxOverlap(bounds, candidateBounds);
        const distance = Math.abs((bounds.minX + bounds.maxX) / 2 - (candidateBounds.minX + candidateBounds.maxX) / 2) +
            Math.abs((bounds.minY + bounds.maxY) / 2 - (candidateBounds.minY + candidateBounds.maxY) / 2);
        const score = overlap * 2 - distance + toNumber(candidate && candidate.confidence, 0) * 0.1;
        if (score > bestScore) {
            bestScore = score;
            best = candidate;
        }
    });
    return best;
}

function normalizeSemanticTerrainArea(area, candidate, context, backend) {
    if (!area || !Array.isArray(area.points) || area.points.length < 3 || !candidate) return null;
    const bounds = polygonBounds(area.points);
    const normalizedArea = polygonArea(area.points);
    if (normalizedArea <= 0.000025 || normalizedArea > 0.42) return null;
    const edgeTouch = (bounds.minX <= 0.004 ? 1 : 0) + (bounds.maxX >= 0.996 ? 1 : 0) + (bounds.minY <= 0.004 ? 1 : 0) + (bounds.maxY >= 0.996 ? 1 : 0);
    if (edgeTouch >= 2 && normalizedArea > 0.04 && toNumber(candidate.confidence, 0) < 0.76) return null;
    const altitudeM = estimateSemanticTerrainAltitudeM(candidate, context, bounds);
    const depthMean = sampleDepthMeanInBounds(context && context.depthScores, context && context.width, context && context.height, bounds);
    const outsideDepth = getTerrainFusionOutsideDepth(context && context.extracted, bounds);
    const category = String(candidate.semanticCategory || 'positive');
    const depthSupport = category === 'negative'
        ? clamp(Math.max(0, outsideDepth - depthMean) / 0.09, 0, 1)
        : clamp(Math.max(0, depthMean - outsideDepth) / 0.09, 0, 1);
    const confidence = clamp(toNumber(area.confidence, 0.45) * 0.48 + toNumber(candidate.confidence, 0.45) * 0.34 + depthSupport * 0.18, 0.05, 0.98);
    if (confidence < 0.22) return null;
    const confidenceLabel = getTerrainFusionConfidenceLabel(confidence);
    return Object.assign({}, area, {
        altitudeM,
        label: 'Semantic ' + (candidate.semanticClassLabel || titleCaseFeatureLabel(candidate.featureLabel)) + ' ' + formatSignedMeters(altitudeM),
        confidence: Math.round(confidence * 100) / 100,
        confidenceLabel,
        terrainType: category === 'negative' ? 'depression' : 'positive',
        source: 'semantic-terrain',
        featureLabel: normalizeDetectorLabel(candidate.featureLabel),
        semanticClassId: candidate.semanticClassId,
        semanticClassIndex: candidate.semanticClassIndex,
        semanticClassLabel: candidate.semanticClassLabel,
        semanticCategory: category,
        score: Math.max(toNumber(area.score, 0), toNumber(candidate.score, 0)),
        semanticBackend: backend || '',
        depthSupport: Math.round(depthSupport * 1000) / 1000
    });
}

function buildSemanticBoxFallbackAreas(candidates, existingAreas, maxAreas) {
    const output = Array.isArray(existingAreas) ? existingAreas.slice() : [];
    const limit = Math.max(1, Math.round(toNumber(maxAreas, 48)));
    const sorted = (Array.isArray(candidates) ? candidates : []).slice().sort((a, b) => {
        if (toNumber(b.confidence, 0) !== toNumber(a.confidence, 0)) return toNumber(b.confidence, 0) - toNumber(a.confidence, 0);
        return toNumber(b.pixelCount, 0) - toNumber(a.pixelCount, 0);
    });
    let accepted = 0;
    sorted.forEach((candidate) => {
        if (output.length >= limit) return;
        if (!candidate || !Array.isArray(candidate.points) || candidate.points.length < 3) return;
        const category = String(candidate.semanticCategory || '').trim();
        if (category !== 'positive' && category !== 'negative') return;
        const bounds = polygonBounds(candidate.points);
        const area = polygonArea(candidate.points);
        if (area <= 0.00003 || area > 0.22) return;
        const edgeTouch = (bounds.minX <= 0.004 ? 1 : 0) + (bounds.maxX >= 0.996 ? 1 : 0) + (bounds.minY <= 0.004 ? 1 : 0) + (bounds.maxY >= 0.996 ? 1 : 0);
        if (edgeTouch >= 2 && area > 0.025) return;
        const depthSupport = toNumber(candidate.depthSupport, 0);
        const score = toNumber(candidate.score, candidate.confidence || 0);
        if (depthSupport < 0.06 && score < 0.42) return;
        const confidence = clamp(toNumber(candidate.confidence, 0.42) * 0.68 + depthSupport * 0.14, 0.12, 0.72);
        const fallback = Object.assign({}, candidate, {
            confidence: Math.round(confidence * 100) / 100,
            confidenceLabel: getTerrainFusionConfidenceLabel(confidence),
            source: 'semantic-box-fallback',
            semanticFallback: true
        });
        if (isDuplicateArea(fallback, output)) return;
        output.push(fallback);
        accepted += 1;
    });
    return {
        areas: output,
        accepted
    };
}

function buildSemanticVisualFallbackCandidates(extracted, pixels, imageFeatures, message, context, maxAreas) {
    const terrainClass = getSemanticTerrainClassById('unclassified-terrain') || { id: 'unclassified-terrain', index: 0, label: 'Unclassified terrain', category: 'positive', ratio: 0.44 };
    const promptCandidates = buildDeepHeightmapPromptCandidates(extracted, pixels, imageFeatures, Object.assign({}, message || {}, {
        maxDeepHeightmapPrompts: clamp(Math.round(toNumber(maxAreas, 48)), 12, 96)
    }));
    const output = [];
    const seen = [];
    (Array.isArray(promptCandidates) ? promptCandidates : []).forEach((candidate) => {
        if (!candidate || !Array.isArray(candidate.points) || candidate.points.length < 3) return;
        const bounds = polygonBounds(candidate.points);
        const area = polygonArea(candidate.points);
        if (area <= 0.00004 || area > 0.16) return;
        const edgeTouch = (bounds.minX <= 0.004 ? 1 : 0) + (bounds.maxX >= 0.996 ? 1 : 0) + (bounds.minY <= 0.004 ? 1 : 0) + (bounds.maxY >= 0.996 ? 1 : 0);
        if (edgeTouch >= 2 && area > 0.02) return;
        const stats = sampleFeatureStatsForBounds(bounds, context && context.imageFeatures, context && context.width, context && context.height);
        if (stats.meanRoad > 0.72 && Math.max(stats.meanStructure, stats.meanRoof) < 0.3) return;
        const depthMean = sampleDepthMeanInBounds(context && context.depthScores, context && context.width, context && context.height, bounds);
        const outsideDepth = getTerrainFusionOutsideDepth(context && context.extracted, bounds);
        const depthSupport = clamp(Math.max(0, depthMean - outsideDepth) / 0.08, 0, 1);
        const signal = Math.max(depthSupport, stats.meanStructure * 0.72, stats.meanRoof * 0.72, toNumber(candidate.fusionSeedScore, candidate.confidence || 0));
        if (signal < 0.14) return;
        for (let index = 0; index < seen.length; index += 1) {
            if (detectorBoxOverlap(bounds, seen[index]) > 0.45) return;
        }
        seen.push(bounds);
        const confidence = clamp(toNumber(candidate.confidence, 0.34) * 0.42 + signal * 0.3 + depthSupport * 0.16 + 0.08, 0.14, 0.64);
        output.push(Object.assign({}, candidate, {
            label: 'Semantic Visual Fallback ' + formatSignedMeters(candidate.altitudeM),
            confidence: Math.round(confidence * 100) / 100,
            confidenceLabel: getTerrainFusionConfidenceLabel(confidence),
            source: 'semantic-visual-fallback',
            featureLabel: 'unclassified terrain',
            semanticClassId: terrainClass.id,
            semanticClassIndex: terrainClass.index,
            semanticClassLabel: terrainClass.label,
            semanticCategory: terrainClass.category,
            terrainType: 'positive',
            score: Math.round(signal * 1000) / 1000,
            pixelCount: Math.round(area * Math.max(1, context && context.width || 1) * Math.max(1, context && context.height || 1)),
            depthSupport: Math.round(depthSupport * 1000) / 1000,
            semanticFallback: true
        }));
    });
    return output.sort((a, b) => toNumber(b.confidence, 0) - toNumber(a.confidence, 0)).slice(0, Math.max(1, Math.round(toNumber(maxAreas, 48))));
}

function buildSemanticHeightmapProposalFromAreas(areas, ignoreAreas, extracted, message) {
    const proposal = buildHeightmapProposalFromAreas(areas, extracted, message);
    const width = Math.max(1, Math.round(toNumber(extracted && extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted && extracted.height, 1)));
    const total = width * height;
    const classData = new Uint8ClampedArray(total);
    const classCounts = {};
    const sorted = (Array.isArray(areas) ? areas : []).slice().sort((a, b) => {
        if (toNumber(b.confidence, 0) !== toNumber(a.confidence, 0)) return toNumber(b.confidence, 0) - toNumber(a.confidence, 0);
        return polygonArea(b.points) - polygonArea(a.points);
    });
    sorted.forEach((area) => {
        const classIndex = clamp(Math.round(toNumber(area && area.semanticClassIndex, 0)), 0, 255);
        if (!classIndex || !Array.isArray(area && area.points) || area.points.length < 3) return;
        const bounds = polygonBounds(area.points);
        const minX = clamp(Math.floor(bounds.minX * width), 0, width - 1);
        const maxX = clamp(Math.ceil(bounds.maxX * width), minX, width - 1);
        const minY = clamp(Math.floor(bounds.minY * height), 0, height - 1);
        const maxY = clamp(Math.ceil(bounds.maxY * height), minY, height - 1);
        for (let y = minY; y <= maxY; y += 1) {
            const normalizedY = (y + 0.5) / height;
            for (let x = minX; x <= maxX; x += 1) {
                const normalizedX = (x + 0.5) / width;
                if (!isNormalizedPointInPolygon(normalizedX, normalizedY, area.points)) continue;
                const index = y * width + x;
                if (!proposal.confidenceData[index]) continue;
                classData[index] = classIndex;
            }
        }
    });
    let ignoredPixelCount = 0;
    (Array.isArray(ignoreAreas) ? ignoreAreas : []).forEach((area) => {
        const classIndex = clamp(Math.round(toNumber(area && area.semanticClassIndex, 0)), 0, 255);
        if (!classIndex || !Array.isArray(area && area.points) || area.points.length < 3) return;
        const bounds = polygonBounds(area.points);
        const minX = clamp(Math.floor(bounds.minX * width), 0, width - 1);
        const maxX = clamp(Math.ceil(bounds.maxX * width), minX, width - 1);
        const minY = clamp(Math.floor(bounds.minY * height), 0, height - 1);
        const maxY = clamp(Math.ceil(bounds.maxY * height), minY, height - 1);
        for (let y = minY; y <= maxY; y += 1) {
            const normalizedY = (y + 0.5) / height;
            for (let x = minX; x <= maxX; x += 1) {
                const normalizedX = (x + 0.5) / width;
                if (!isNormalizedPointInPolygon(normalizedX, normalizedY, area.points)) continue;
                const index = y * width + x;
                if (proposal.confidenceData[index]) ignoredPixelCount += 1;
                proposal.data[index] = proposal.groundIndex;
                proposal.confidenceData[index] = 0;
                classData[index] = classIndex;
            }
        }
    });
    let proposedPixelCount = 0;
    let highConfidencePixelCount = 0;
    for (let index = 0; index < total; index += 1) {
        const classIndex = classData[index];
        if (classIndex) {
            const classDef = SEMANTIC_TERRAIN_CLASS_DEFS[classIndex - 1];
            const id = classDef && classDef.id || 'unknown';
            classCounts[id] = (classCounts[id] || 0) + 1;
        }
        if (!proposal.confidenceData[index]) continue;
        proposedPixelCount += 1;
        if (proposal.confidenceData[index] >= 176) highConfidencePixelCount += 1;
    }
    return Object.assign({}, proposal, {
        data: proposal.data,
        confidenceData: proposal.confidenceData,
        classData,
        classMap: getSemanticTerrainClassMap(),
        semanticClassCounts: classCounts,
        semanticIgnoredPixelCount: ignoredPixelCount,
        proposedPixelCount,
        highConfidencePixelCount
    });
}

function buildPromptNegativesAroundBounds(bounds, promptBox, center, limit) {
    const safeBounds = sanitizeNormalizedRegion(bounds);
    const safeBox = sanitizeNormalizedRegion(promptBox || expandNormalizedBounds(safeBounds, 0.04));
    const safeCenter = {
        x: clamp(toNumber(center && center.x, (safeBounds.minX + safeBounds.maxX) / 2), safeBox.minX, safeBox.maxX),
        y: clamp(toNumber(center && center.y, (safeBounds.minY + safeBounds.maxY) / 2), safeBox.minY, safeBox.maxY)
    };
    const padX = Math.max(0.006, (safeBox.maxX - safeBox.minX) * 0.12);
    const padY = Math.max(0.006, (safeBox.maxY - safeBox.minY) * 0.12);
    const candidates = [
        { x: safeBounds.minX - padX, y: safeCenter.y, label: 0 },
        { x: safeBounds.maxX + padX, y: safeCenter.y, label: 0 },
        { x: safeCenter.x, y: safeBounds.minY - padY, label: 0 },
        { x: safeCenter.x, y: safeBounds.maxY + padY, label: 0 },
        { x: safeBounds.minX - padX, y: safeBounds.minY - padY, label: 0 },
        { x: safeBounds.maxX + padX, y: safeBounds.maxY + padY, label: 0 }
    ];
    const output = [];
    candidates.forEach((point) => {
        if (output.length >= Math.max(1, Math.round(toNumber(limit, 4)))) return;
        const clamped = {
            x: roundNorm(clamp(point.x, safeBox.minX, safeBox.maxX)),
            y: roundNorm(clamp(point.y, safeBox.minY, safeBox.maxY)),
            label: 0
        };
        if (!isPointInsideBounds(clamped, safeBounds)) output.push(clamped);
    });
    return output;
}

function buildSamPromptForRoofArea(area) {
    const bounds = polygonBounds(area && area.points);
    const width = Math.max(0.0001, bounds.maxX - bounds.minX);
    const height = Math.max(0.0001, bounds.maxY - bounds.minY);
    const candidateArea = Math.max(0.000001, boundsArea(bounds));
    const pad = clamp(Math.sqrt(candidateArea) * 0.24, 0.008, 0.055);
    const promptBox = expandNormalizedBounds(bounds, pad);
    const centroid = area && area.centroid || {};
    const center = {
        x: clamp(toNumber(centroid.x, (bounds.minX + bounds.maxX) / 2), bounds.minX, bounds.maxX),
        y: clamp(toNumber(centroid.y, (bounds.minY + bounds.maxY) / 2), bounds.minY, bounds.maxY),
        label: 1
    };
    if (area && (area.samPromptBox || Array.isArray(area.samPromptPoints))) {
        const explicitBox = sanitizeNormalizedRegion(area.samPromptBox || promptBox);
        const positives = [];
        const negatives = [];
        (Array.isArray(area.samPromptPoints) ? area.samPromptPoints : []).forEach((point) => {
            const normalized = {
                x: roundNorm(clamp(toNumber(point && point.x, center.x), 0, 1)),
                y: roundNorm(clamp(toNumber(point && point.y, center.y), 0, 1)),
                label: Math.round(toNumber(point && point.label, 1)) ? 1 : 0
            };
            if (normalized.label) positives.push(normalized);
            else negatives.push(normalized);
        });
        if (!positives.length) positives.push({ x: roundNorm(center.x), y: roundNorm(center.y), label: 1 });
        buildPromptNegativesAroundBounds(bounds, explicitBox, positives[0], 6 - negatives.length).forEach((point) => {
            negatives.push(point);
        });
        return {
            points: positives.slice(0, 4).concat(negatives.slice(0, 6)),
            box: explicitBox,
            bounds,
            width,
            height,
            area: candidateArea
        };
    }
    const points = [center].concat(buildPromptNegativesAroundBounds(bounds, promptBox, center, 4));
    return { points, box: promptBox, bounds, width, height, area: candidateArea };
}

async function decodeSamRoofPrompt(segmenter, embeddings, imageProcessed, prompt, useBox) {
    const reshaped = imageProcessed && imageProcessed.reshaped_input_sizes && imageProcessed.reshaped_input_sizes[0] || [1, 1];
    const reshapedHeight = Math.max(1, toNumber(reshaped[0], 1));
    const reshapedWidth = Math.max(1, toNumber(reshaped[1], 1));
    const promptPoints = Array.isArray(prompt && prompt.points) ? prompt.points : [];
    const points = [];
    const labels = [];
    promptPoints.forEach((point) => {
        points.push(clamp(toNumber(point.x, 0), 0, 1) * reshapedWidth);
        points.push(clamp(toNumber(point.y, 0), 0, 1) * reshapedHeight);
        labels.push(BigInt(Math.round(toNumber(point.label, 1))));
    });
    const input_points = new segmenter.Tensor('float32', points, [1, 1, promptPoints.length, 2]);
    const input_labels = new segmenter.Tensor('int64', labels, [1, 1, promptPoints.length]);
    const input = Object.assign({}, embeddings, { input_points, input_labels });
    if (useBox && prompt && prompt.box) {
        input.input_boxes = new segmenter.Tensor('float32', [
            clamp(prompt.box.minX, 0, 1) * reshapedWidth,
            clamp(prompt.box.minY, 0, 1) * reshapedHeight,
            clamp(prompt.box.maxX, 0, 1) * reshapedWidth,
            clamp(prompt.box.maxY, 0, 1) * reshapedHeight
        ], [1, 1, 4]);
    }
    const output = await segmenter.model(input);
    const masks = await segmenter.processor.post_process_masks(
        output.pred_masks,
        imageProcessed.original_sizes,
        imageProcessed.reshaped_input_sizes
    );
    return {
        mask: segmenter.RawImage.fromTensor(masks[0][0]),
        scores: Array.prototype.slice.call(output.iou_scores && output.iou_scores.data || [])
    };
}

function isSamMaskPixel(mask, numMasks, maskIndex, pixelIndex) {
    const data = mask && mask.data;
    if (!data) return false;
    return toNumber(data[pixelIndex * numMasks + maskIndex], 0) > 0;
}

function findSamMaskSeed(mask, numMasks, maskIndex, center) {
    const width = Math.max(1, Math.round(toNumber(mask && mask.width, 1)));
    const height = Math.max(1, Math.round(toNumber(mask && mask.height, 1)));
    const targetX = clamp(Math.round(toNumber(center && center.x, 0.5) * (width - 1)), 0, width - 1);
    const targetY = clamp(Math.round(toNumber(center && center.y, 0.5) * (height - 1)), 0, height - 1);
    const targetIndex = targetY * width + targetX;
    if (isSamMaskPixel(mask, numMasks, maskIndex, targetIndex)) {
        return { index: targetIndex, distance: 0 };
    }
    let bestIndex = -1;
    let bestDistance = Infinity;
    const total = width * height;
    for (let index = 0; index < total; index += 1) {
        if (!isSamMaskPixel(mask, numMasks, maskIndex, index)) continue;
        const x = index % width;
        const y = Math.floor(index / width);
        const dx = (x - targetX) / width;
        const dy = (y - targetY) / height;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) {
            bestDistance = distance;
            bestIndex = index;
        }
    }
    return {
        index: bestIndex,
        distance: bestIndex >= 0 ? Math.sqrt(bestDistance) : Infinity
    };
}

function extractSamMaskComponent(mask, numMasks, maskIndex, center) {
    const width = Math.max(1, Math.round(toNumber(mask && mask.width, 1)));
    const height = Math.max(1, Math.round(toNumber(mask && mask.height, 1)));
    const total = width * height;
    const seed = findSamMaskSeed(mask, numMasks, maskIndex, center);
    if (seed.index < 0 || seed.distance > 0.12) return null;
    const visited = new Uint8Array(total);
    const mark = new Uint8Array(total);
    const queue = new Int32Array(total);
    const pixels = [];
    let head = 0;
    let tail = 0;
    let sumX = 0;
    let sumY = 0;
    queue[tail] = seed.index;
    tail += 1;
    visited[seed.index] = 1;
    while (head < tail) {
        const current = queue[head];
        head += 1;
        if (!isSamMaskPixel(mask, numMasks, maskIndex, current)) continue;
        pixels.push(current);
        mark[current] = 1;
        const x = current % width;
        const y = Math.floor(current / width);
        sumX += x;
        sumY += y;
        for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
                if (!dx && !dy) continue;
                const nx = x + dx;
                const ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                const neighbor = ny * width + nx;
                if (visited[neighbor]) continue;
                visited[neighbor] = 1;
                queue[tail] = neighbor;
                tail += 1;
            }
        }
    }
    return {
        width,
        height,
        pixels,
        mark,
        sumX,
        sumY,
        seedDistance: seed.distance
    };
}

function sampleFeatureStatsForPixels(pixels, maskWidth, maskHeight, features, featureWidth, featureHeight) {
    const stats = {
        meanRoof: 0,
        meanStructure: 0,
        meanRoad: 0,
        meanShadow: 0,
        meanPerspective: 0,
        roadShare: 0,
        shadowShare: 0,
        perspectiveGroundShare: 0
    };
    const total = Array.isArray(pixels) ? pixels.length : 0;
    if (!total || !features || !featureWidth || !featureHeight) return stats;
    let roof = 0;
    let structure = 0;
    let road = 0;
    let shadow = 0;
    let perspective = 0;
    let roadHigh = 0;
    let shadowHigh = 0;
    let perspectiveGroundHigh = 0;
    pixels.forEach((pixel) => {
        const x = pixel % maskWidth;
        const y = Math.floor(pixel / maskWidth);
        const fx = Math.min(featureWidth - 1, Math.max(0, Math.floor(((x + 0.5) * featureWidth) / maskWidth)));
        const fy = Math.min(featureHeight - 1, Math.max(0, Math.floor(((y + 0.5) * featureHeight) / maskHeight)));
        const index = fy * featureWidth + fx;
        const roofValue = features.roof && index < features.roof.length ? clamp(features.roof[index], 0, 1) : 0;
        const structureValue = features.structure && index < features.structure.length ? clamp(features.structure[index], 0, 1) : 0;
        const roadValue = features.road && index < features.road.length ? clamp(features.road[index], 0, 1) : 0;
        const shadowValue = features.shadow && index < features.shadow.length ? clamp(features.shadow[index], 0, 1) : 0;
        const perspectiveValue = features.perspectiveField && index < features.perspectiveField.length ? clamp(features.perspectiveField[index], 0, 1) : 0;
        const perspectiveGroundValue = features.perspectiveGround && index < features.perspectiveGround.length ? clamp(features.perspectiveGround[index], 0, 1) : 0;
        roof += roofValue;
        structure += structureValue;
        road += roadValue;
        shadow += shadowValue;
        perspective += perspectiveValue;
        if (roadValue > 0.68) roadHigh += 1;
        if (shadowValue > 0.64) shadowHigh += 1;
        if (perspectiveGroundValue > 0.56 && perspectiveValue < 0.34) perspectiveGroundHigh += 1;
    });
    stats.meanRoof = roof / total;
    stats.meanStructure = structure / total;
    stats.meanRoad = road / total;
    stats.meanShadow = shadow / total;
    stats.meanPerspective = perspective / total;
    stats.roadShare = roadHigh / total;
    stats.shadowShare = shadowHigh / total;
    stats.perspectiveGroundShare = perspectiveGroundHigh / total;
    return stats;
}

function sampleFeatureEdgeSignalAt(features, width, height, x, y) {
    if (!features || !width || !height) return 0;
    const xi = clamp(Math.round(clamp(toNumber(x, 0), 0, 1) * (width - 1)), 0, width - 1);
    const yi = clamp(Math.round(clamp(toNumber(y, 0), 0, 1) * (height - 1)), 0, height - 1);
    const index = yi * width + xi;
    const outline = features.outline && index < features.outline.length ? clamp(features.outline[index], 0, 1) : 0;
    const structure = features.structure && index < features.structure.length ? clamp(features.structure[index], 0, 1) : 0;
    const roof = features.roof && index < features.roof.length ? clamp(features.roof[index], 0, 1) : 0;
    const road = features.road && index < features.road.length ? clamp(features.road[index], 0, 1) : 0;
    const shadow = features.shadow && index < features.shadow.length ? clamp(features.shadow[index], 0, 1) : 0;
    const perspective = features.perspectiveField && index < features.perspectiveField.length ? clamp(features.perspectiveField[index], 0, 1) : 0;
    const perspectiveGround = features.perspectiveGround && index < features.perspectiveGround.length ? clamp(features.perspectiveGround[index], 0, 1) : 0;
    return clamp(outline * 0.46 + structure * 0.26 + roof * 0.17 + perspective * 0.14 - road * 0.12 - shadow * 0.08 - perspectiveGround * 0.08, 0, 1);
}

function snapPolygonToFeatureEdges(points, features, width, height, limitBounds, radiusPx) {
    const source = Array.isArray(points) ? points : [];
    if (!source.length || !features || !width || !height) return { points: source, snapCount: 0 };
    const bounds = sanitizeNormalizedRegion(limitBounds || polygonBounds(source));
    const radius = clamp(Math.round(toNumber(radiusPx, 3)), 1, 8);
    const maxX = Math.max(1, width - 1);
    const maxY = Math.max(1, height - 1);
    let snapCount = 0;
    const snapped = source.map((point) => {
        const base = {
            x: clamp(toNumber(point && point.x, 0), bounds.minX, bounds.maxX),
            y: clamp(toNumber(point && point.y, 0), bounds.minY, bounds.maxY)
        };
        const basePixelX = base.x * maxX;
        const basePixelY = base.y * maxY;
        const baseSignal = sampleFeatureEdgeSignalAt(features, width, height, base.x, base.y);
        let best = base;
        let bestSignal = baseSignal;
        let bestRank = baseSignal;
        for (let dy = -radius; dy <= radius; dy += 1) {
            for (let dx = -radius; dx <= radius; dx += 1) {
                if (dx * dx + dy * dy > radius * radius) continue;
                const nx = clamp((basePixelX + dx) / maxX, bounds.minX, bounds.maxX);
                const ny = clamp((basePixelY + dy) / maxY, bounds.minY, bounds.maxY);
                const signal = sampleFeatureEdgeSignalAt(features, width, height, nx, ny);
                const rank = signal - Math.sqrt(dx * dx + dy * dy) * 0.012;
                if (rank > bestRank) {
                    bestRank = rank;
                    bestSignal = signal;
                    best = { x: nx, y: ny };
                }
            }
        }
        const accepted = bestSignal > baseSignal + 0.07 || bestSignal > 0.62 && bestRank > baseSignal + 0.015;
        if (accepted) snapCount += 1;
        return accepted
            ? { x: roundNorm(best.x), y: roundNorm(best.y) }
            : { x: roundNorm(base.x), y: roundNorm(base.y) };
    });
    return { points: snapped, snapCount };
}

function buildSamAreaFromComponent(component, candidate, prompt, score, features, featureWidth, featureHeight) {
    if (!component || !Array.isArray(component.pixels) || component.pixels.length < 8) return null;
    const total = component.width * component.height;
    const maskArea = component.pixels.length / Math.max(1, total);
    const candidateArea = Math.max(0.000001, polygonArea(candidate && candidate.points));
    const maxArea = Math.min(0.12, Math.max(prompt.area * 3.2, candidateArea * 4.2, 0.0025));
    const minArea = Math.max(0.000045, candidateArea * 0.16);
    if (maskArea < minArea || maskArea > maxArea) return null;
    const pixelBox = pixelBounds(component.pixels, component.width);
    const boxWidth = Math.max(1, pixelBox.maxX - pixelBox.minX + 1);
    const boxHeight = Math.max(1, pixelBox.maxY - pixelBox.minY + 1);
    const fillRatio = component.pixels.length / Math.max(1, boxWidth * boxHeight);
    const aspect = Math.max(boxWidth / boxHeight, boxHeight / boxWidth);
    if (fillRatio < 0.12 || aspect > 8.5 || aspect > 5.4 && fillRatio < 0.24) return null;
    const pointLimit = getSamRoofPointLimit(maskArea);
    let polygon = buildPolygonFromComponent(component.pixels, component.mark, component.width, component.height, pointLimit);
    const snapStartedAt = nowMs();
    let edgeSnapCount = 0;
    if (features && featureWidth && featureHeight && polygon.length >= 3) {
        const snapRadius = clamp(Math.round(Math.sqrt(Math.max(candidateArea, maskArea)) * Math.min(featureWidth, featureHeight) * 0.1), 2, 7);
        const snapped = snapPolygonToFeatureEdges(polygon, features, featureWidth, featureHeight, expandNormalizedBounds(prompt.box, 0.006), snapRadius);
        edgeSnapCount = Math.max(0, Math.round(toNumber(snapped.snapCount, 0)));
        polygon = simplifyClosedPolygon(snapped.points, pointLimit).map((point) => ({
            x: roundNorm(point.x),
            y: roundNorm(point.y)
        }));
    }
    const edgeSnapMs = Math.round(nowMs() - snapStartedAt);
    const polygonAreaValue = polygonArea(polygon);
    if (polygon.length < 3 || polygonAreaValue < minArea || polygonAreaValue > maxArea) return null;
    const bounds = polygonBounds(polygon);
    const promptOverlap = boundsOverlapRatio(bounds, prompt.box);
    if (promptOverlap < 0.34) return null;
    const stats = sampleFeatureStatsForPixels(component.pixels, component.width, component.height, features, featureWidth, featureHeight);
    const featureSignal = Math.max(stats.meanRoof, stats.meanStructure);
    if (!isRoadTolerantFeature(candidate && candidate.featureLabel) && stats.roadShare > 0.48 && featureSignal < 0.46) return null;
    if (stats.shadowShare > 0.58 && featureSignal < 0.5) return null;
    if (!isRoadTolerantFeature(candidate && candidate.featureLabel) && stats.perspectiveGroundShare > 0.52 && stats.meanPerspective < 0.38 && featureSignal < 0.52) return null;
    const centroid = {
        x: roundNorm((component.sumX / component.pixels.length) / component.width),
        y: roundNorm((component.sumY / component.pixels.length) / component.height)
    };
    const dx = centroid.x - toNumber(candidate && candidate.centroid && candidate.centroid.x, centroid.x);
    const dy = centroid.y - toNumber(candidate && candidate.centroid && candidate.centroid.y, centroid.y);
    const centerDistance = Math.sqrt(dx * dx + dy * dy);
    if (centerDistance > 0.16 && promptOverlap < 0.56) return null;
    const altitudeM = Math.round(toNumber(candidate && candidate.altitudeM, 0) * 10) / 10;
    const compactness = clamp(fillRatio / Math.max(1, Math.sqrt(aspect)), 0, 1);
    const confidence = clamp(
        toNumber(candidate && candidate.confidence, 0.55) * 0.38 +
        clamp(score, 0, 1) * 0.34 +
        compactness * 0.16 +
        featureSignal * 0.16 -
        stats.meanRoad * 0.08 -
        stats.meanShadow * 0.08 +
        stats.meanPerspective * 0.11 -
        stats.perspectiveGroundShare * 0.08,
        0.12,
        0.96
    );
    const featureLabel = candidate && candidate.featureLabel || (candidate && candidate.source === 'map-roof-semantic' ? 'roof' : 'feature');
    const featureTitle = titleCaseFeatureLabel(featureLabel);
    return {
        points: polygon,
        altitudeM,
        label: 'AI ' + featureTitle + ' ' + formatSignedMeters(altitudeM),
        confidence: Math.round(confidence * 100) / 100,
        centroid,
        source: 'detector-sam-feature',
        featureLabel: normalizeDetectorLabel(featureLabel),
        score: Math.round(clamp(score, 0, 1) * 1000) / 1000,
        pixelCount: component.pixels.length,
        edgeSnapCount,
        edgeSnapMs
    };
}

function selectSamRoofArea(decoded, candidate, prompt, features, featureWidth, featureHeight) {
    const mask = decoded && decoded.mask;
    const scores = Array.isArray(decoded && decoded.scores) ? decoded.scores : [];
    const numMasks = Math.max(1, scores.length || 1);
    let best = null;
    let bestRank = -Infinity;
    for (let maskIndex = 0; maskIndex < numMasks; maskIndex += 1) {
        const component = extractSamMaskComponent(mask, numMasks, maskIndex, prompt.points[0]);
        const area = buildSamAreaFromComponent(component, candidate, prompt, toNumber(scores[maskIndex], 0), features, featureWidth, featureHeight);
        if (!area) continue;
        const rank = toNumber(area.confidence, 0) + toNumber(area.score, 0) * 0.18 - Math.max(0, polygonArea(area.points) - prompt.area) * 1.8;
        if (rank > bestRank) {
            bestRank = rank;
            best = area;
        }
    }
    return best;
}

function unionNormalizedBounds(a, b) {
    const first = sanitizeNormalizedRegion(a);
    const second = sanitizeNormalizedRegion(b);
    return sanitizeNormalizedRegion({
        minX: Math.min(first.minX, second.minX),
        minY: Math.min(first.minY, second.minY),
        maxX: Math.max(first.maxX, second.maxX),
        maxY: Math.max(first.maxY, second.maxY)
    });
}

function ensureMinNormalizedBounds(bounds, minSize) {
    const safe = sanitizeNormalizedRegion(bounds);
    const size = clamp(toNumber(minSize, 0.04), 0.002, 1);
    const centerX = (safe.minX + safe.maxX) / 2;
    const centerY = (safe.minY + safe.maxY) / 2;
    const halfW = Math.max((safe.maxX - safe.minX) / 2, size / 2);
    const halfH = Math.max((safe.maxY - safe.minY) / 2, size / 2);
    return sanitizeNormalizedRegion({
        minX: clamp(centerX - halfW, 0, 1),
        minY: clamp(centerY - halfH, 0, 1),
        maxX: clamp(centerX + halfW, 0, 1),
        maxY: clamp(centerY + halfH, 0, 1)
    });
}

function getSam2CandidateCropBounds(candidate, prompt, context) {
    const candidateBounds = polygonBounds(candidate && candidate.points);
    const promptBox = sanitizeNormalizedRegion(prompt && prompt.box || candidateBounds);
    const combined = unionNormalizedBounds(candidateBounds, promptBox);
    const baseArea = Math.max(boundsArea(combined), Math.max(0.000001, polygonArea(candidate && candidate.points)));
    const assistMode = normalizeAssistMode(context && context.assistMode);
    const padding = clamp(Math.sqrt(baseArea) * (assistMode ? 0.82 : 0.58), assistMode ? 0.026 : 0.014, assistMode ? 0.18 : 0.105);
    const minSize = assistMode ? 0.082 : 0.044;
    return ensureMinNormalizedBounds(expandNormalizedBounds(combined, padding), minSize);
}

function mapFullPointToSam2Crop(point, cropBounds) {
    const mapped = mapFullPointToRegion(point, cropBounds);
    return {
        x: roundNorm(mapped.x),
        y: roundNorm(mapped.y),
        label: Math.round(toNumber(point && point.label, 1))
    };
}

function mapSam2CropPointToFull(point, cropBounds) {
    const mapped = mapRegionPointToFull(point, cropBounds);
    return {
        x: roundNorm(mapped.x),
        y: roundNorm(mapped.y)
    };
}

function findBestFeatureInteriorPoint(bounds, features, width, height) {
    if (!features || !width || !height) return null;
    const safe = sanitizeNormalizedRegion(bounds);
    const stepsX = clamp(Math.round((safe.maxX - safe.minX) * width), 4, 30);
    const stepsY = clamp(Math.round((safe.maxY - safe.minY) * height), 4, 30);
    let best = null;
    let bestScore = -Infinity;
    for (let yStep = 0; yStep < stepsY; yStep += 1) {
        const y = safe.minY + (yStep + 0.5) / stepsY * (safe.maxY - safe.minY);
        const yi = clamp(Math.round(y * (height - 1)), 0, height - 1);
        for (let xStep = 0; xStep < stepsX; xStep += 1) {
            const x = safe.minX + (xStep + 0.5) / stepsX * (safe.maxX - safe.minX);
            const xi = clamp(Math.round(x * (width - 1)), 0, width - 1);
            const index = yi * width + xi;
            const roof = features.roof && index < features.roof.length ? clamp(features.roof[index], 0, 1) : 0;
            const structure = features.structure && index < features.structure.length ? clamp(features.structure[index], 0, 1) : 0;
            const outline = features.outline && index < features.outline.length ? clamp(features.outline[index], 0, 1) : 0;
            const road = features.road && index < features.road.length ? clamp(features.road[index], 0, 1) : 0;
            const shadow = features.shadow && index < features.shadow.length ? clamp(features.shadow[index], 0, 1) : 0;
            const perspective = features.perspectiveField && index < features.perspectiveField.length ? clamp(features.perspectiveField[index], 0, 1) : 0;
            const score = structure * 0.42 + roof * 0.34 + outline * 0.14 + perspective * 0.16 - road * 0.22 - shadow * 0.08;
            if (score > bestScore) {
                bestScore = score;
                best = { x: roundNorm(x), y: roundNorm(y), label: 1 };
            }
        }
    }
    return bestScore > 0.18 ? best : null;
}

function findGroundNegativePoint(searchBounds, avoidBounds, features, width, height) {
    if (!features || !width || !height) return null;
    const search = sanitizeNormalizedRegion(searchBounds);
    const avoid = sanitizeNormalizedRegion(avoidBounds);
    const stepsX = clamp(Math.round((search.maxX - search.minX) * width), 6, 36);
    const stepsY = clamp(Math.round((search.maxY - search.minY) * height), 6, 36);
    let best = null;
    let bestScore = -Infinity;
    for (let yStep = 0; yStep < stepsY; yStep += 1) {
        const y = search.minY + (yStep + 0.5) / stepsY * (search.maxY - search.minY);
        const yi = clamp(Math.round(y * (height - 1)), 0, height - 1);
        for (let xStep = 0; xStep < stepsX; xStep += 1) {
            const x = search.minX + (xStep + 0.5) / stepsX * (search.maxX - search.minX);
            if (x >= avoid.minX && x <= avoid.maxX && y >= avoid.minY && y <= avoid.maxY) continue;
            const xi = clamp(Math.round(x * (width - 1)), 0, width - 1);
            const index = yi * width + xi;
            const road = features.road && index < features.road.length ? clamp(features.road[index], 0, 1) : 0;
            const perspectiveGround = features.perspectiveGround && index < features.perspectiveGround.length ? clamp(features.perspectiveGround[index], 0, 1) : 0;
            const shadow = features.shadow && index < features.shadow.length ? clamp(features.shadow[index], 0, 1) : 0;
            const structure = features.structure && index < features.structure.length ? clamp(features.structure[index], 0, 1) : 0;
            const score = road * 0.52 + perspectiveGround * 0.4 + shadow * 0.08 - structure * 0.18;
            if (score > bestScore) {
                bestScore = score;
                best = { x: roundNorm(x), y: roundNorm(y), label: 0 };
            }
        }
    }
    return bestScore > 0.36 ? best : null;
}

function addSam2PromptPoint(points, point, label, minDistance) {
    if (!point) return;
    const normalized = {
        x: roundNorm(clamp(toNumber(point.x, 0.5), 0, 1)),
        y: roundNorm(clamp(toNumber(point.y, 0.5), 0, 1)),
        label: Math.round(toNumber(label, point.label)) > 0 ? 1 : Math.round(toNumber(label, point.label)) < 0 ? -1 : 0
    };
    const distanceLimit = Math.max(0.000001, toNumber(minDistance, 0.018));
    for (let index = 0; index < points.length; index += 1) {
        const existing = points[index];
        const dx = existing.x - normalized.x;
        const dy = existing.y - normalized.y;
        if (Math.sqrt(dx * dx + dy * dy) < distanceLimit && existing.label === normalized.label) return;
    }
    points.push(normalized);
}

function buildSam2PromptPoints(candidate, prompt, cropBounds, context) {
    const features = context && context.imageFeatures;
    const width = Math.max(1, Math.round(toNumber(context && context.width, 1)));
    const height = Math.max(1, Math.round(toNumber(context && context.height, 1)));
    const positives = [];
    const negatives = [];
    const promptPoints = Array.isArray(prompt && prompt.points) ? prompt.points : [];
    promptPoints.forEach((point) => {
        const mapped = mapFullPointToSam2Crop(point, cropBounds);
        if (mapped.x < -0.02 || mapped.y < -0.02 || mapped.x > 1.02 || mapped.y > 1.02) return;
        if (Math.round(toNumber(point && point.label, 1))) addSam2PromptPoint(positives, mapped, 1, 0.012);
        else addSam2PromptPoint(negatives, mapped, 0, 0.012);
    });
    const bounds = sanitizeNormalizedRegion(prompt && prompt.bounds || polygonBounds(candidate && candidate.points));
    const center = {
        x: (bounds.minX + bounds.maxX) / 2,
        y: (bounds.minY + bounds.maxY) / 2,
        label: 1
    };
    addSam2PromptPoint(positives, mapFullPointToSam2Crop(candidate && candidate.centroid || center, cropBounds), 1, 0.018);
    const bestFeature = findBestFeatureInteriorPoint(bounds, features, width, height);
    if (bestFeature) addSam2PromptPoint(positives, mapFullPointToSam2Crop(bestFeature, cropBounds), 1, 0.018);
    addSam2PromptPoint(positives, mapFullPointToSam2Crop(center, cropBounds), 1, 0.018);
    const groundNegative = findGroundNegativePoint(cropBounds, prompt && prompt.box || bounds, features, width, height);
    if (groundNegative) addSam2PromptPoint(negatives, mapFullPointToSam2Crop(groundNegative, cropBounds), 0, 0.018);
    const outside = buildPromptNegativesAroundBounds(bounds, sanitizeNormalizedRegion(prompt && prompt.box || cropBounds), center, 6);
    outside.forEach((point) => {
        addSam2PromptPoint(negatives, mapFullPointToSam2Crop(point, cropBounds), 0, 0.018);
    });
    const output = positives.slice(0, 4).concat(negatives.slice(0, 4));
    if (!output.some((point) => point.label > 0)) {
        addSam2PromptPoint(output, { x: 0.5, y: 0.5, label: 1 }, 1, 0.01);
    }
    while (output.length < 2) {
        output.push({ x: 0, y: 0, label: -1 });
    }
    return output.slice(0, 8);
}

function buildSam2ImageTensor(ort, pixels, cropBounds) {
    const sourceWidth = Math.max(1, Math.round(toNumber(pixels && pixels.width, 1)));
    const sourceHeight = Math.max(1, Math.round(toNumber(pixels && pixels.height, 1)));
    const sourceData = pixels && pixels.data;
    if (!sourceData || !sourceData.length) throw new Error('SAM2_PIXEL_DATA_UNAVAILABLE');
    const bounds = sanitizeNormalizedRegion(cropBounds);
    const inputSize = SAM2_INPUT_SIZE;
    const total = inputSize * inputSize;
    const tensor = new Float32Array(3 * total);
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    for (let y = 0; y < inputSize; y += 1) {
        const normalizedY = bounds.minY + (y + 0.5) / inputSize * (bounds.maxY - bounds.minY);
        const sourceY = clamp(Math.floor(normalizedY * sourceHeight), 0, sourceHeight - 1);
        for (let x = 0; x < inputSize; x += 1) {
            const normalizedX = bounds.minX + (x + 0.5) / inputSize * (bounds.maxX - bounds.minX);
            const sourceX = clamp(Math.floor(normalizedX * sourceWidth), 0, sourceWidth - 1);
            const sourceOffset = (sourceY * sourceWidth + sourceX) * 4;
            const pixelIndex = y * inputSize + x;
            tensor[pixelIndex] = ((toNumber(sourceData[sourceOffset], 0) / 255) - mean[0]) / std[0];
            tensor[total + pixelIndex] = ((toNumber(sourceData[sourceOffset + 1], 0) / 255) - mean[1]) / std[1];
            tensor[total * 2 + pixelIndex] = ((toNumber(sourceData[sourceOffset + 2], 0) / 255) - mean[2]) / std[2];
        }
    }
    return new ort.Tensor('float32', tensor, [1, 3, inputSize, inputSize]);
}

function getSessionNameByAliases(names, aliases, fallbackIndex) {
    const list = Array.isArray(names) ? names : [];
    for (let aliasIndex = 0; aliasIndex < aliases.length; aliasIndex += 1) {
        const alias = String(aliases[aliasIndex] || '').toLowerCase();
        const exact = list.find((name) => String(name || '').toLowerCase() === alias);
        if (exact) return exact;
    }
    for (let aliasIndex = 0; aliasIndex < aliases.length; aliasIndex += 1) {
        const alias = String(aliases[aliasIndex] || '').toLowerCase();
        const partial = list.find((name) => String(name || '').toLowerCase().indexOf(alias) !== -1);
        if (partial) return partial;
    }
    return list[Math.max(0, Math.min(list.length - 1, Math.round(toNumber(fallbackIndex, 0))))] || aliases[0];
}

function getNamedTensor(outputs, session, aliases, fallbackIndex) {
    const names = Object.keys(outputs || {});
    const sessionNames = session && Array.isArray(session.outputNames) ? session.outputNames : names;
    const name = getSessionNameByAliases(sessionNames, aliases, fallbackIndex);
    if (outputs && outputs[name]) return outputs[name];
    const fallbackName = names[Math.max(0, Math.min(names.length - 1, Math.round(toNumber(fallbackIndex, 0))))];
    return fallbackName ? outputs[fallbackName] : null;
}

function buildSam2PointTensors(ort, points) {
    const safePoints = (Array.isArray(points) ? points : []).slice(0, 8);
    while (safePoints.length < 2) safePoints.push({ x: 0, y: 0, label: -1 });
    const pointData = new Float32Array(safePoints.length * 2);
    const labelData = new Float32Array(safePoints.length);
    safePoints.forEach((point, index) => {
        pointData[index * 2] = clamp(toNumber(point && point.x, 0), 0, 1) * SAM2_INPUT_SIZE;
        pointData[index * 2 + 1] = clamp(toNumber(point && point.y, 0), 0, 1) * SAM2_INPUT_SIZE;
        labelData[index] = Math.round(toNumber(point && point.label, -1));
    });
    return {
        point_coords: new ort.Tensor('float32', pointData, [1, safePoints.length, 2]),
        point_labels: new ort.Tensor('float32', labelData, [1, safePoints.length])
    };
}

function buildSam2DecoderFeeds(segmenter, encoderOutputs, promptPoints) {
    const ort = segmenter.ort;
    const inputs = Array.isArray(segmenter.decoder.inputNames) ? segmenter.decoder.inputNames : [];
    const tensors = buildSam2PointTensors(ort, promptPoints);
    const expected = {
        image_embed: getNamedTensor(encoderOutputs, segmenter.encoder, ['image_embed', 'image_embeddings'], 0),
        high_res_feats_0: getNamedTensor(encoderOutputs, segmenter.encoder, ['high_res_feats_0', 'high_res_feat0'], 1),
        high_res_feats_1: getNamedTensor(encoderOutputs, segmenter.encoder, ['high_res_feats_1', 'high_res_feat1'], 2),
        point_coords: tensors.point_coords,
        point_labels: tensors.point_labels,
        mask_input: new ort.Tensor('float32', new Float32Array(SAM2_MASK_SIZE * SAM2_MASK_SIZE), [1, 1, SAM2_MASK_SIZE, SAM2_MASK_SIZE]),
        has_mask_input: new ort.Tensor('float32', new Float32Array([0]), [1])
    };
    Object.keys(expected).forEach((key) => {
        if (!expected[key]) throw new Error('SAM2_DECODER_INPUT_MISSING_' + key);
    });
    if (!inputs.length) return expected;
    const feeds = {};
    function setFeed(aliases, value, fallbackIndex) {
        const name = getSessionNameByAliases(inputs, aliases, fallbackIndex);
        feeds[name] = value;
    }
    setFeed(['image_embed', 'image_embeddings'], expected.image_embed, 0);
    setFeed(['high_res_feats_0', 'high_res_feat0'], expected.high_res_feats_0, 1);
    setFeed(['high_res_feats_1', 'high_res_feat1'], expected.high_res_feats_1, 2);
    setFeed(['point_coords'], expected.point_coords, 3);
    setFeed(['point_labels'], expected.point_labels, 4);
    setFeed(['mask_input'], expected.mask_input, 5);
    setFeed(['has_mask_input'], expected.has_mask_input, 6);
    return feeds;
}

function buildSam2MaskInfo(maskTensor) {
    const data = maskTensor && maskTensor.data;
    const dims = Array.isArray(maskTensor && maskTensor.dims) ? maskTensor.dims.map((value) => Math.max(1, Math.round(toNumber(value, 1)))) : [];
    if (!data || dims.length < 3) return null;
    const width = dims[dims.length - 1];
    const height = dims[dims.length - 2];
    const numMasks = dims.length >= 4 ? dims[dims.length - 3] : dims[0];
    const stride = width * height;
    const thresholds = [];
    for (let maskIndex = 0; maskIndex < numMasks; maskIndex += 1) {
        let min = Infinity;
        let max = -Infinity;
        const offset = maskIndex * stride;
        for (let index = 0; index < stride; index += 1) {
            const value = toNumber(data[offset + index], 0);
            if (value < min) min = value;
            if (value > max) max = value;
        }
        thresholds[maskIndex] = min >= 0 && max <= 1 ? 0.5 : 0;
    }
    return { data, width, height, numMasks, stride, thresholds };
}

function decodeSam2Outputs(outputs, segmenter) {
    const maskTensor = getNamedTensor(outputs, segmenter.decoder, ['masks', 'low_res_masks'], 0);
    const scoreTensor = getNamedTensor(outputs, segmenter.decoder, ['iou_predictions', 'scores'], 1);
    const maskInfo = buildSam2MaskInfo(maskTensor);
    if (!maskInfo) throw new Error('SAM2_MASK_OUTPUT_MISSING');
    return {
        mask: maskInfo,
        scores: Array.prototype.slice.call(scoreTensor && scoreTensor.data || [])
    };
}

function isSam2MaskPixel(maskInfo, maskIndex, pixelIndex) {
    if (!maskInfo || !maskInfo.data) return false;
    const threshold = toNumber(maskInfo.thresholds && maskInfo.thresholds[maskIndex], 0);
    return toNumber(maskInfo.data[maskIndex * maskInfo.stride + pixelIndex], 0) > threshold;
}

function findSam2MaskSeed(maskInfo, maskIndex, center) {
    const width = Math.max(1, Math.round(toNumber(maskInfo && maskInfo.width, 1)));
    const height = Math.max(1, Math.round(toNumber(maskInfo && maskInfo.height, 1)));
    const targetX = clamp(Math.round(toNumber(center && center.x, 0.5) * (width - 1)), 0, width - 1);
    const targetY = clamp(Math.round(toNumber(center && center.y, 0.5) * (height - 1)), 0, height - 1);
    const targetIndex = targetY * width + targetX;
    if (isSam2MaskPixel(maskInfo, maskIndex, targetIndex)) return { index: targetIndex, distance: 0 };
    let bestIndex = -1;
    let bestDistance = Infinity;
    const total = width * height;
    for (let index = 0; index < total; index += 1) {
        if (!isSam2MaskPixel(maskInfo, maskIndex, index)) continue;
        const x = index % width;
        const y = Math.floor(index / width);
        const dx = (x - targetX) / width;
        const dy = (y - targetY) / height;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) {
            bestDistance = distance;
            bestIndex = index;
        }
    }
    return {
        index: bestIndex,
        distance: bestIndex >= 0 ? Math.sqrt(bestDistance) : Infinity
    };
}

function extractSam2MaskComponent(maskInfo, maskIndex, center) {
    const width = Math.max(1, Math.round(toNumber(maskInfo && maskInfo.width, 1)));
    const height = Math.max(1, Math.round(toNumber(maskInfo && maskInfo.height, 1)));
    const total = width * height;
    const seed = findSam2MaskSeed(maskInfo, maskIndex, center);
    if (seed.index < 0 || seed.distance > 0.16) return null;
    const visited = new Uint8Array(total);
    const mark = new Uint8Array(total);
    const queue = new Int32Array(total);
    const pixels = [];
    let head = 0;
    let tail = 0;
    let sumX = 0;
    let sumY = 0;
    queue[tail] = seed.index;
    tail += 1;
    visited[seed.index] = 1;
    while (head < tail) {
        const current = queue[head];
        head += 1;
        if (!isSam2MaskPixel(maskInfo, maskIndex, current)) continue;
        pixels.push(current);
        mark[current] = 1;
        const x = current % width;
        const y = Math.floor(current / width);
        sumX += x;
        sumY += y;
        for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
                if (!dx && !dy) continue;
                const nx = x + dx;
                const ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                const neighbor = ny * width + nx;
                if (visited[neighbor]) continue;
                visited[neighbor] = 1;
                queue[tail] = neighbor;
                tail += 1;
            }
        }
    }
    return {
        width,
        height,
        pixels,
        mark,
        sumX,
        sumY,
        seedDistance: seed.distance
    };
}

function sampleFeatureStatsForCropPixels(pixels, maskWidth, maskHeight, cropBounds, features, featureWidth, featureHeight) {
    const stats = {
        meanRoof: 0,
        meanStructure: 0,
        meanRoad: 0,
        meanShadow: 0,
        meanPerspective: 0,
        roadShare: 0,
        shadowShare: 0,
        perspectiveGroundShare: 0
    };
    const total = Array.isArray(pixels) ? pixels.length : 0;
    if (!total || !features || !featureWidth || !featureHeight) return stats;
    const bounds = sanitizeNormalizedRegion(cropBounds);
    let roof = 0;
    let structure = 0;
    let road = 0;
    let shadow = 0;
    let perspective = 0;
    let roadHigh = 0;
    let shadowHigh = 0;
    let perspectiveGroundHigh = 0;
    pixels.forEach((pixel) => {
        const x = pixel % maskWidth;
        const y = Math.floor(pixel / maskWidth);
        const normalizedX = bounds.minX + ((x + 0.5) / maskWidth) * (bounds.maxX - bounds.minX);
        const normalizedY = bounds.minY + ((y + 0.5) / maskHeight) * (bounds.maxY - bounds.minY);
        const fx = clamp(Math.round(normalizedX * (featureWidth - 1)), 0, featureWidth - 1);
        const fy = clamp(Math.round(normalizedY * (featureHeight - 1)), 0, featureHeight - 1);
        const index = fy * featureWidth + fx;
        const roofValue = features.roof && index < features.roof.length ? clamp(features.roof[index], 0, 1) : 0;
        const structureValue = features.structure && index < features.structure.length ? clamp(features.structure[index], 0, 1) : 0;
        const roadValue = features.road && index < features.road.length ? clamp(features.road[index], 0, 1) : 0;
        const shadowValue = features.shadow && index < features.shadow.length ? clamp(features.shadow[index], 0, 1) : 0;
        const perspectiveValue = features.perspectiveField && index < features.perspectiveField.length ? clamp(features.perspectiveField[index], 0, 1) : 0;
        const perspectiveGroundValue = features.perspectiveGround && index < features.perspectiveGround.length ? clamp(features.perspectiveGround[index], 0, 1) : 0;
        roof += roofValue;
        structure += structureValue;
        road += roadValue;
        shadow += shadowValue;
        perspective += perspectiveValue;
        if (roadValue > 0.68) roadHigh += 1;
        if (shadowValue > 0.64) shadowHigh += 1;
        if (perspectiveGroundValue > 0.56 && perspectiveValue < 0.34) perspectiveGroundHigh += 1;
    });
    stats.meanRoof = roof / total;
    stats.meanStructure = structure / total;
    stats.meanRoad = road / total;
    stats.meanShadow = shadow / total;
    stats.meanPerspective = perspective / total;
    stats.roadShare = roadHigh / total;
    stats.shadowShare = shadowHigh / total;
    stats.perspectiveGroundShare = perspectiveGroundHigh / total;
    return stats;
}

function buildSam2AreaFromComponent(component, candidate, prompt, cropBounds, score, features, featureWidth, featureHeight) {
    if (!component || !Array.isArray(component.pixels) || component.pixels.length < 8) return null;
    const cropArea = Math.max(0.000001, boundsArea(cropBounds));
    const maskArea = component.pixels.length / Math.max(1, component.width * component.height) * cropArea;
    const candidateArea = Math.max(0.000001, polygonArea(candidate && candidate.points));
    const maxArea = Math.min(0.12, Math.max(toNumber(prompt && prompt.area, candidateArea) * 3.35, candidateArea * 4.4, 0.0025));
    const minArea = Math.max(0.000035, candidateArea * 0.12);
    if (maskArea < minArea || maskArea > maxArea) return null;
    const pixelBox = pixelBounds(component.pixels, component.width);
    const boxWidth = Math.max(1, pixelBox.maxX - pixelBox.minX + 1);
    const boxHeight = Math.max(1, pixelBox.maxY - pixelBox.minY + 1);
    const fillRatio = component.pixels.length / Math.max(1, boxWidth * boxHeight);
    const aspect = Math.max(boxWidth / boxHeight, boxHeight / boxWidth);
    if (fillRatio < 0.11 || aspect > 8.8 || aspect > 5.6 && fillRatio < 0.22) return null;
    const pointLimit = maskArea > 0.018 ? 64 : maskArea > 0.0022 ? 48 : maskArea > 0.0007 ? 36 : 24;
    const localPolygon = buildPolygonFromComponent(component.pixels, component.mark, component.width, component.height, pointLimit);
    let polygon = localPolygon.map((point) => mapSam2CropPointToFull(point, cropBounds));
    const snapStartedAt = nowMs();
    let edgeSnapCount = 0;
    if (features && featureWidth && featureHeight && polygon.length >= 3) {
        const snapRadius = clamp(Math.round(Math.sqrt(Math.max(candidateArea, maskArea)) * Math.min(featureWidth, featureHeight) * 0.11), 2, 8);
        const snapped = snapPolygonToFeatureEdges(polygon, features, featureWidth, featureHeight, expandNormalizedBounds(prompt && prompt.box || cropBounds, 0.01), snapRadius);
        edgeSnapCount = Math.max(0, Math.round(toNumber(snapped.snapCount, 0)));
        polygon = simplifyClosedPolygon(snapped.points, pointLimit).map((point) => ({
            x: roundNorm(point.x),
            y: roundNorm(point.y)
        }));
    }
    const edgeSnapMs = Math.round(nowMs() - snapStartedAt);
    const polygonAreaValue = polygonArea(polygon);
    if (polygon.length < 3 || polygonAreaValue < minArea || polygonAreaValue > maxArea) return null;
    const bounds = polygonBounds(polygon);
    const promptOverlap = boundsOverlapRatio(bounds, prompt && prompt.box || cropBounds);
    if (promptOverlap < 0.32) return null;
    const stats = sampleFeatureStatsForCropPixels(component.pixels, component.width, component.height, cropBounds, features, featureWidth, featureHeight);
    const featureSignal = Math.max(stats.meanRoof, stats.meanStructure);
    const featureLabel = candidate && candidate.featureLabel || (candidate && candidate.source === 'map-roof-semantic' ? 'roof' : 'feature');
    if (!isRoadTolerantFeature(featureLabel) && stats.roadShare > 0.48 && featureSignal < 0.46) return null;
    if (stats.shadowShare > 0.6 && featureSignal < 0.5) return null;
    if (!isRoadTolerantFeature(featureLabel) && stats.perspectiveGroundShare > 0.5 && stats.meanPerspective < 0.38 && featureSignal < 0.52) return null;
    const centroid = {
        x: roundNorm(cropBounds.minX + (component.sumX / component.pixels.length) / component.width * (cropBounds.maxX - cropBounds.minX)),
        y: roundNorm(cropBounds.minY + (component.sumY / component.pixels.length) / component.height * (cropBounds.maxY - cropBounds.minY))
    };
    const dx = centroid.x - toNumber(candidate && candidate.centroid && candidate.centroid.x, centroid.x);
    const dy = centroid.y - toNumber(candidate && candidate.centroid && candidate.centroid.y, centroid.y);
    const centerDistance = Math.sqrt(dx * dx + dy * dy);
    if (centerDistance > 0.18 && promptOverlap < 0.54) return null;
    const altitudeM = Math.round(toNumber(candidate && candidate.altitudeM, 0) * 10) / 10;
    const compactness = clamp(fillRatio / Math.max(1, Math.sqrt(aspect)), 0, 1);
    const confidence = clamp(
        toNumber(candidate && candidate.confidence, 0.55) * 0.33 +
        clamp(score, 0, 1) * 0.32 +
        compactness * 0.18 +
        featureSignal * 0.17 -
        stats.meanRoad * 0.08 -
        stats.meanShadow * 0.08 +
        stats.meanPerspective * 0.12 -
        stats.perspectiveGroundShare * 0.1 +
        Math.min(0.05, edgeSnapCount / Math.max(1, polygon.length) * 0.08),
        0.12,
        0.98
    );
    const featureTitle = titleCaseFeatureLabel(featureLabel);
    return {
        points: polygon,
        altitudeM,
        label: 'AI ' + featureTitle + ' ' + formatSignedMeters(altitudeM),
        confidence: Math.round(confidence * 100) / 100,
        centroid,
        source: 'sam2-precision-feature',
        featureLabel: normalizeDetectorLabel(featureLabel),
        score: Math.round(clamp(score, 0, 1) * 1000) / 1000,
        pixelCount: component.pixels.length,
        edgeSnapCount,
        edgeSnapMs
    };
}

function selectSam2Area(decoded, candidate, prompt, cropBounds, features, featureWidth, featureHeight) {
    const mask = decoded && decoded.mask;
    const scores = Array.isArray(decoded && decoded.scores) ? decoded.scores : [];
    const numMasks = Math.max(1, mask && mask.numMasks || scores.length || 1);
    let best = null;
    let bestRank = -Infinity;
    const center = mapFullPointToSam2Crop(candidate && candidate.centroid || (prompt && prompt.points && prompt.points[0]), cropBounds);
    for (let maskIndex = 0; maskIndex < numMasks; maskIndex += 1) {
        const component = extractSam2MaskComponent(mask, maskIndex, center);
        const area = buildSam2AreaFromComponent(component, candidate, prompt, cropBounds, toNumber(scores[maskIndex], 0.54), features, featureWidth, featureHeight);
        if (!area) continue;
        const rank = toNumber(area.confidence, 0) + toNumber(area.score, 0) * 0.22 - Math.max(0, polygonArea(area.points) - toNumber(prompt && prompt.area, 0)) * 1.7;
        if (rank > bestRank) {
            bestRank = rank;
            best = area;
        }
    }
    return best;
}

async function runSam2Candidate(segmenter, pixels, candidate, context, requestId, index, total) {
    const prompt = buildSamPromptForRoofArea(candidate);
    const cropBounds = getSam2CandidateCropBounds(candidate, prompt, context);
    const imageTensor = buildSam2ImageTensor(segmenter.ort, pixels, cropBounds);
    const encoderInputName = getSessionNameByAliases(segmenter.encoder.inputNames, ['image'], 0);
    postProgress(requestId, 'SAM2 Precision crop ' + (index + 1) + '/' + total);
    const encoderOutputs = await segmenter.encoder.run({ [encoderInputName]: imageTensor });
    const promptPoints = buildSam2PromptPoints(candidate, prompt, cropBounds, context);
    let decoderOutputs = null;
    try {
        decoderOutputs = await segmenter.decoder.run(buildSam2DecoderFeeds(segmenter, encoderOutputs, promptPoints));
    } catch (multiPromptError) {
        const firstPositive = promptPoints.find((point) => point.label > 0) || { x: 0.5, y: 0.5, label: 1 };
        const firstNegative = promptPoints.find((point) => point.label === 0) || { x: 0, y: 0, label: -1 };
        decoderOutputs = await segmenter.decoder.run(buildSam2DecoderFeeds(segmenter, encoderOutputs, [firstPositive, firstNegative]));
    }
    const decoded = decodeSam2Outputs(decoderOutputs, segmenter);
    return selectSam2Area(
        decoded,
        candidate,
        prompt,
        cropBounds,
        context && context.imageFeatures,
        Math.max(1, Math.round(toNumber(context && context.width, 1))),
        Math.max(1, Math.round(toNumber(context && context.height, 1)))
    );
}

async function refineFeatureAreasWithSam2(pixels, featureAreas, context, requestId) {
    if (!pixels || !pixels.data) throw new Error('SAM2_PIXELS_UNAVAILABLE');
    const qualityMode = sanitizeQualityMode(context && context.qualityMode);
    const assistMode = normalizeAssistMode(context && context.assistMode);
    const limit = assistMode ? 1 : qualityMode === 'ultra' ? 24 : 16;
    const maxAreas = Math.max(1, Math.min(limit, Math.round(toNumber(context && context.maxAreas, limit))));
    const candidates = (Array.isArray(featureAreas) ? featureAreas : []).slice(0, maxAreas);
    if (!candidates.length) {
        return { areas: [], backend: '', modelId: '', edgeSnapMs: 0, snapAccepted: 0, sam2Accepted: 0, sam2Rejected: 0, warnings: [], sam2Ms: 0 };
    }
    const startedAt = nowMs();
    const segmenter = await loadSam2Segmenter(requestId);
    const output = [];
    let failures = 0;
    let edgeSnapMs = 0;
    let snapAccepted = 0;
    for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index];
        try {
            const area = await runSam2Candidate(segmenter, pixels, candidate, context, requestId, index, candidates.length);
            if (area && !isDuplicateArea(area, output)) {
                edgeSnapMs += Math.max(0, Math.round(toNumber(area.edgeSnapMs, 0)));
                if (toNumber(area.edgeSnapCount, 0) > 0) snapAccepted += 1;
                output.push(area);
            }
        } catch (error) {
            failures += 1;
        }
    }
    return {
        areas: output.sort((a, b) => {
            if (b.confidence !== a.confidence) return b.confidence - a.confidence;
            return b.pixelCount - a.pixelCount;
        }),
        backend: segmenter.backend,
        modelId: segmenter.modelId,
        edgeSnapMs,
        snapAccepted,
        sam2Ms: Math.round(nowMs() - startedAt),
        sam2Accepted: output.length,
        sam2Rejected: Math.max(0, candidates.length - output.length),
        warnings: failures ? ['Some SAM2 Precision crops could not be decoded.'] : []
    };
}

async function refineFeatureAreasWithSlimSam(imageUrl, featureAreas, context, requestId) {
    const qualityMode = sanitizeQualityMode(context && context.qualityMode);
    const candidates = (Array.isArray(featureAreas) ? featureAreas : []).slice(0, Math.max(1, Math.min(qualityMode === 'ultra' ? 64 : 40, Math.round(toNumber(context && context.maxAreas, 24)))));
    if (!candidates.length) {
        return { areas: [], backend: '', modelId: '', edgeSnapMs: 0, snapAccepted: 0, samRejected: 0, warnings: [] };
    }
    const segmenter = await loadSamSegmenter(requestId);
    postProgress(requestId, 'Encoding map for SlimSAM feature segmentation');
    const imageInput = await segmenter.RawImage.fromURL(imageUrl);
    const imageProcessed = await segmenter.processor(imageInput);
    const imageEmbeddings = await segmenter.model.get_image_embeddings(imageProcessed);
    const output = [];
    let decodeFailures = 0;
    let edgeSnapMs = 0;
    let snapAccepted = 0;
    for (let index = 0; index < candidates.length; index += 1) {
        if (index === 0 || index % 4 === 0) {
            postProgress(requestId, 'Segmenting feature candidates with SlimSAM ' + (index + 1) + '/' + candidates.length);
        }
        const candidate = candidates[index];
        const prompt = buildSamPromptForRoofArea(candidate);
        try {
            let decoded = null;
            try {
                decoded = await decodeSamRoofPrompt(segmenter, imageEmbeddings, imageProcessed, prompt, true);
            } catch (boxError) {
                decoded = await decodeSamRoofPrompt(segmenter, imageEmbeddings, imageProcessed, prompt, false);
            }
            const area = selectSamRoofArea(
                decoded,
                candidate,
                prompt,
                context && context.imageFeatures,
                Math.max(1, Math.round(toNumber(context && context.width, 1))),
                Math.max(1, Math.round(toNumber(context && context.height, 1)))
            );
            if (area && !isDuplicateArea(area, output)) {
                edgeSnapMs += Math.max(0, Math.round(toNumber(area.edgeSnapMs, 0)));
                if (toNumber(area.edgeSnapCount, 0) > 0) snapAccepted += 1;
                output.push(area);
            }
        } catch (error) {
            decodeFailures += 1;
        }
    }
    return {
        areas: output.sort((a, b) => {
            if (b.confidence !== a.confidence) return b.confidence - a.confidence;
            return b.pixelCount - a.pixelCount;
        }),
        backend: segmenter.backend,
        modelId: segmenter.modelId,
        edgeSnapMs,
        snapAccepted,
        samRejected: Math.max(0, candidates.length - output.length),
        warnings: decodeFailures ? ['Some SlimSAM feature candidates could not be decoded.'] : []
    };
}

async function refineFeatureAreasWithSam(imageUrl, featureAreas, context, requestId) {
    const edgePrecision = sanitizeEdgePrecision(context && context.edgePrecision);
    const qualityMode = sanitizeQualityMode(context && context.qualityMode);
    const candidateLimit = Math.max(1, Math.min(qualityMode === 'ultra' ? 64 : 40, Math.round(toNumber(context && context.maxAreas, 24))));
    const candidates = (Array.isArray(featureAreas) ? featureAreas : []).slice(0, candidateLimit);
    const empty = {
        areas: [],
        backend: '',
        modelId: '',
        edgeSnapMs: 0,
        snapAccepted: 0,
        samRejected: 0,
        sam2Ms: 0,
        sam2Accepted: 0,
        sam2Rejected: 0,
        sam2FallbackReason: '',
        edgeGraphAccepted: 0,
        warnings: []
    };
    if (!candidates.length) return empty;
    if (edgePrecision !== 'sam2') {
        try {
            const slim = await refineFeatureAreasWithSlimSam(imageUrl, candidates, context, requestId);
            return Object.assign({}, empty, slim, {
                edgePrecision: 'standard',
                sam2FallbackReason: '',
                edgeGraphAccepted: 0
            });
        } catch (error) {
            return Object.assign({}, empty, {
                edgePrecision: 'standard',
                backend: 'edge-graph-fallback',
                warnings: ['SlimSAM feature segmentation unavailable; edge-graph fallback used.']
            });
        }
    }

    let sam2 = Object.assign({}, empty);
    let sam2FallbackReason = '';
    try {
        sam2 = await refineFeatureAreasWithSam2(context && context.samPixels, candidates, context, requestId);
    } catch (error) {
        sam2FallbackReason = String(error && error.message || error || 'SAM2_PRECISION_FAILED');
    }

    const remaining = candidates.filter((candidate) => {
        return !isDuplicateArea(candidate, sam2.areas || []);
    });
    let slim = Object.assign({}, empty);
    if (remaining.length) {
        try {
            const remainingMax = Math.max(1, Math.round(toNumber(context && context.maxAreas, remaining.length)) - (Array.isArray(sam2.areas) ? sam2.areas.length : 0));
            slim = await refineFeatureAreasWithSlimSam(imageUrl, remaining, Object.assign({}, context || {}, { maxAreas: remainingMax }), requestId);
        } catch (error) {
            if (!sam2FallbackReason) sam2FallbackReason = String(error && error.message || error || 'SLIMSAM_FALLBACK_FAILED');
        }
    }
    const maxAreas = Math.max(1, Math.round(toNumber(context && context.maxAreas, candidateLimit)));
    const sam2Areas = Array.isArray(sam2.areas) ? sam2.areas : [];
    const slimAreas = Array.isArray(slim.areas) ? slim.areas : [];
    const merged = mergeAreas(sam2Areas, slimAreas, maxAreas);
    const sam2Accepted = sam2Areas.length;
    const backend = sam2Accepted
        ? 'sam2-webgpu'
        : slimAreas.length
            ? 'sam2-fallback-slimsam'
            : 'edge-graph-fallback';
    const warnings = []
        .concat(Array.isArray(sam2.warnings) ? sam2.warnings : [])
        .concat(Array.isArray(slim.warnings) ? slim.warnings : []);
    if (sam2FallbackReason) warnings.push('SAM2 Precision unavailable; SlimSAM/local fallback used.');
    return {
        areas: merged,
        backend,
        modelId: [sam2Accepted ? sam2.modelId : '', slim.modelId].filter(Boolean).join('+'),
        edgeSnapMs: Math.max(0, Math.round(toNumber(sam2.edgeSnapMs, 0) + toNumber(slim.edgeSnapMs, 0))),
        snapAccepted: Math.max(0, Math.round(toNumber(sam2.snapAccepted, 0) + toNumber(slim.snapAccepted, 0))),
        samRejected: Math.max(0, toNumber(sam2.sam2Rejected, 0) + toNumber(slim.samRejected, 0)),
        sam2Ms: Math.max(0, Math.round(toNumber(sam2.sam2Ms, 0))),
        sam2Accepted,
        sam2Rejected: Math.max(0, Math.round(toNumber(sam2.sam2Rejected, sam2Accepted ? 0 : candidates.length))),
        sam2FallbackReason,
        edgeGraphAccepted: 0,
        warnings,
        edgePrecision: 'sam2'
    };
}

function getTerrainFusionConfidenceLabel(confidence) {
    const value = clamp(toNumber(confidence, 0), 0, 1);
    if (value >= 0.76) return 'high';
    if (value >= 0.56) return 'medium';
    return 'low';
}

function getTerrainFusionAltitude(depthValue, terrainType, message) {
    const groundHeightM = toNumber(message && message.groundHeightM, 0);
    const span = Math.max(0.5, toNumber(message && message.maxHeightM, 12));
    const levels = sanitizeDepthTransferLevels(message && message.depthLevels);
    if (String(terrainType || '') === 'depression') {
        const dropLevel = clamp(Math.round((1 - clamp(depthValue, 0, 1)) * (levels - 1)), 1, levels - 1);
        return Math.round((groundHeightM - span * (dropLevel / Math.max(1, levels - 1))) * 10) / 10;
    }
    const level = clamp(Math.round(clamp(depthValue, 0, 1) * (levels - 1)), 1, levels - 1);
    return Math.round((groundHeightM + span * (level / Math.max(1, levels - 1))) * 10) / 10;
}

function sampleTerrainFusionFeatureAt(features, width, height, normalizedX, normalizedY) {
    const x = clamp(Math.round(clamp(normalizedX, 0, 1) * (width - 1)), 0, width - 1);
    const y = clamp(Math.round(clamp(normalizedY, 0, 1) * (height - 1)), 0, height - 1);
    const index = y * width + x;
    return {
        structure: features && features.structure && index < features.structure.length ? clamp(features.structure[index], 0, 1) : 0,
        roof: features && features.roof && index < features.roof.length ? clamp(features.roof[index], 0, 1) : 0,
        outline: features && features.outline && index < features.outline.length ? clamp(features.outline[index], 0, 1) : 0,
        road: features && features.road && index < features.road.length ? clamp(features.road[index], 0, 1) : 0,
        shadow: features && features.shadow && index < features.shadow.length ? clamp(features.shadow[index], 0, 1) : 0
    };
}

function getTerrainFusionDepthAt(extracted, normalizedX, normalizedY) {
    const width = Math.max(1, Math.round(toNumber(extracted && extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted && extracted.height, 1)));
    const x = clamp(Math.round(clamp(normalizedX, 0, 1) * (width - 1)), 0, width - 1);
    const y = clamp(Math.round(clamp(normalizedY, 0, 1) * (height - 1)), 0, height - 1);
    const index = y * width + x;
    return clamp(toNumber(extracted && extracted.scores && extracted.scores[index], 0), 0, 1);
}

function getTerrainFusionOutsideDepth(extracted, bounds, markLookup) {
    const width = Math.max(1, Math.round(toNumber(extracted && extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted && extracted.height, 1)));
    const safe = sanitizeNormalizedRegion(bounds);
    const pad = clamp(Math.sqrt(boundsArea(safe)) * 0.16, 0.012, 0.055);
    const minX = clamp(Math.floor((safe.minX - pad) * width), 0, width - 1);
    const maxX = clamp(Math.ceil((safe.maxX + pad) * width), minX, width - 1);
    const minY = clamp(Math.floor((safe.minY - pad) * height), 0, height - 1);
    const maxY = clamp(Math.ceil((safe.maxY + pad) * height), minY, height - 1);
    const samples = [];
    for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
            const insideBox = x / width >= safe.minX && x / width <= safe.maxX && y / height >= safe.minY && y / height <= safe.maxY;
            const index = y * width + x;
            if (insideBox && markLookup && markLookup(index)) continue;
            if (!insideBox || x === minX || x === maxX || y === minY || y === maxY) {
                samples.push(clamp(toNumber(extracted && extracted.scores && extracted.scores[index], 0), 0, 1));
            }
        }
    }
    if (!samples.length) return getTerrainFusionDepthAt(extracted, (safe.minX + safe.maxX) / 2, (safe.minY + safe.maxY) / 2);
    samples.sort((a, b) => a - b);
    return samples[Math.floor(samples.length * 0.5)] || 0;
}

function sampleTerrainFusionSam2ComponentStats(component, cropBounds, extracted, features, featureWidth, featureHeight) {
    const total = Array.isArray(component && component.pixels) ? component.pixels.length : 0;
    const stats = {
        pixelCount: total,
        p15: 0,
        p50: 0,
        p75: 0,
        p85: 0,
        p90: 0,
        meanDepth: 0,
        outsideDepth: 0,
        localDelta: 0,
        depthStability: 0,
        featureBoundary: 0,
        meanRoad: 0,
        meanShadow: 0,
        bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
        edgeTouchCount: 0
    };
    if (!total) return stats;
    const bounds = sanitizeNormalizedRegion(cropBounds);
    const values = [];
    let sumDepth = 0;
    let featureBoundary = 0;
    let road = 0;
    let shadow = 0;
    let minX = 1;
    let minY = 1;
    let maxX = 0;
    let maxY = 0;
    const step = Math.max(1, Math.ceil(total / 12000));
    for (let index = 0; index < total; index += step) {
        const pixel = component.pixels[index];
        const localX = pixel % component.width;
        const localY = Math.floor(pixel / component.width);
        const normalizedX = bounds.minX + ((localX + 0.5) / component.width) * (bounds.maxX - bounds.minX);
        const normalizedY = bounds.minY + ((localY + 0.5) / component.height) * (bounds.maxY - bounds.minY);
        minX = Math.min(minX, normalizedX);
        minY = Math.min(minY, normalizedY);
        maxX = Math.max(maxX, normalizedX);
        maxY = Math.max(maxY, normalizedY);
        const depth = getTerrainFusionDepthAt(extracted, normalizedX, normalizedY);
        values.push(depth);
        sumDepth += depth;
        const feature = sampleTerrainFusionFeatureAt(features, featureWidth, featureHeight, normalizedX, normalizedY);
        featureBoundary += Math.max(feature.structure, feature.roof * 0.74, feature.outline);
        road += feature.road;
        shadow += feature.shadow;
    }
    values.sort((a, b) => a - b);
    function percentile(level) {
        return values[clamp(Math.round((values.length - 1) * clamp(level, 0, 1)), 0, values.length - 1)] || 0;
    }
    const fullBounds = sanitizeNormalizedRegion({ minX, minY, maxX, maxY });
    const outsideDepth = getTerrainFusionOutsideDepth(extracted, fullBounds);
    const p15 = percentile(0.15);
    const p50 = percentile(0.5);
    const p75 = percentile(0.75);
    const p85 = percentile(0.85);
    const p90 = percentile(0.9);
    stats.p15 = p15;
    stats.p50 = p50;
    stats.p75 = p75;
    stats.p85 = p85;
    stats.p90 = p90;
    stats.meanDepth = sumDepth / Math.max(1, values.length);
    stats.outsideDepth = outsideDepth;
    stats.localDelta = stats.meanDepth - outsideDepth;
    stats.depthStability = clamp(1 - (p90 - p15) / 0.24, 0, 1);
    stats.featureBoundary = featureBoundary / Math.max(1, values.length);
    stats.meanRoad = road / Math.max(1, values.length);
    stats.meanShadow = shadow / Math.max(1, values.length);
    stats.bounds = fullBounds;
    stats.edgeTouchCount = (fullBounds.minX <= 0.004 ? 1 : 0) + (fullBounds.maxX >= 0.996 ? 1 : 0) + (fullBounds.minY <= 0.004 ? 1 : 0) + (fullBounds.maxY >= 0.996 ? 1 : 0);
    return stats;
}

function buildTerrainFusionAreaFromSam2Component(component, candidate, prompt, cropBounds, score, context) {
    if (!component || !Array.isArray(component.pixels) || component.pixels.length < 12) return null;
    const localPolygon = buildBoundaryTracePolygon(component.pixels, component.mark, component.width, component.height, 96);
    if (!Array.isArray(localPolygon) || localPolygon.length < 3) return null;
    const polygon = simplifyClosedPolygon(localPolygon.map((point) => mapSam2CropPointToFull(point, cropBounds)), 120).map((point) => ({
        x: roundNorm(point.x),
        y: roundNorm(point.y)
    }));
    const area = polygonArea(polygon);
    if (polygon.length < 3 || area < 0.000045 || area > 0.42) return null;
    const bounds = polygonBounds(polygon);
    const stats = sampleTerrainFusionSam2ComponentStats(
        component,
        cropBounds,
        context && context.extracted,
        context && context.imageFeatures,
        Math.max(1, Math.round(toNumber(context && context.width, 1))),
        Math.max(1, Math.round(toNumber(context && context.height, 1)))
    );
    const edgeRisk = stats.edgeTouchCount >= 3 || (stats.edgeTouchCount >= 2 && area > 0.08) || area > 0.28;
    if (edgeRisk) return null;
    const promptOverlap = boundsOverlapRatio(bounds, prompt && prompt.box || cropBounds);
    if (promptOverlap < 0.2) return null;
    const depthSupport = clamp(Math.abs(stats.localDelta) / 0.045, 0, 1);
    const boundarySupport = clamp(stats.featureBoundary * 0.7 + depthSupport * 0.45, 0, 1);
    if (depthSupport < 0.13 && boundarySupport < 0.24 && toNumber(score, 0) < 0.72) return null;
    if (stats.meanRoad > 0.62 && boundarySupport < 0.46 && !isRoadTolerantFeature(candidate && candidate.featureLabel)) return null;
    if (stats.meanShadow > 0.72 && depthSupport < 0.32 && boundarySupport < 0.42) return null;
    const terrainType = stats.localDelta < -0.018 ? 'depression' : 'positive';
    const altitudeDepth = terrainType === 'depression' ? stats.p15 : stats.p85;
    const altitudeM = getTerrainFusionAltitude(altitudeDepth, terrainType, context && context.message);
    const pixelBox = pixelBounds(component.pixels, component.width);
    const boxWidth = Math.max(1, pixelBox.maxX - pixelBox.minX + 1);
    const boxHeight = Math.max(1, pixelBox.maxY - pixelBox.minY + 1);
    const fillRatio = component.pixels.length / Math.max(1, boxWidth * boxHeight);
    const aspect = Math.max(boxWidth / boxHeight, boxHeight / boxWidth);
    const shapeScore = clamp(fillRatio / Math.max(1, Math.sqrt(aspect) * 0.48), 0, 1);
    const confidence = clamp(
        clamp(score, 0, 1) * 0.24 +
        depthSupport * 0.32 +
        boundarySupport * 0.24 +
        stats.depthStability * 0.12 +
        shapeScore * 0.08,
        0.08,
        0.98
    );
    if (confidence < 0.32) return null;
    const confidenceLabel = getTerrainFusionConfidenceLabel(confidence);
    return {
        points: polygon,
        altitudeM,
        label: 'Fusion ' + confidenceLabel + ' ' + (terrainType === 'depression' ? 'depression ' : 'surface ') + formatSignedMeters(altitudeM),
        confidence: Math.round(confidence * 100) / 100,
        confidenceLabel,
        terrainType,
        centroid: {
            x: roundNorm((bounds.minX + bounds.maxX) / 2),
            y: roundNorm((bounds.minY + bounds.maxY) / 2)
        },
        source: 'terrain-fusion',
        featureLabel: normalizeDetectorLabel(candidate && candidate.featureLabel || 'terrain surface'),
        score: Math.round(clamp(score, 0, 1) * 1000) / 1000,
        pixelCount: component.pixels.length,
        depthSupport: Math.round(depthSupport * 1000) / 1000,
        boundarySupport: Math.round(boundarySupport * 1000) / 1000
    };
}

function selectSam2TerrainFusionArea(decoded, candidate, prompt, cropBounds, context) {
    const mask = decoded && decoded.mask;
    const scores = Array.isArray(decoded && decoded.scores) ? decoded.scores : [];
    const numMasks = Math.max(1, mask && mask.numMasks || scores.length || 1);
    let best = null;
    let bestRank = -Infinity;
    const center = mapFullPointToSam2Crop(candidate && candidate.centroid || (prompt && prompt.points && prompt.points[0]), cropBounds);
    for (let maskIndex = 0; maskIndex < numMasks; maskIndex += 1) {
        const component = extractSam2MaskComponent(mask, maskIndex, center);
        const area = buildTerrainFusionAreaFromSam2Component(component, candidate, prompt, cropBounds, toNumber(scores[maskIndex], 0.54), context);
        if (!area) continue;
        const rank = toNumber(area.confidence, 0) + toNumber(area.depthSupport, 0) * 0.18 + toNumber(area.boundarySupport, 0) * 0.12 - Math.max(0, polygonArea(area.points) - toNumber(prompt && prompt.area, 0.01)) * 0.85;
        if (rank > bestRank) {
            bestRank = rank;
            best = area;
        }
    }
    return best;
}

async function runSam2TerrainFusionCandidate(segmenter, pixels, candidate, context, requestId, index, total) {
    const prompt = buildSamPromptForRoofArea(candidate);
    const cropBounds = getSam2CandidateCropBounds(candidate, prompt, Object.assign({}, context || {}, { assistMode: 'point' }));
    const imageTensor = buildSam2ImageTensor(segmenter.ort, pixels, cropBounds);
    const encoderInputName = getSessionNameByAliases(segmenter.encoder.inputNames, ['image'], 0);
    postProgress(requestId, 'SAM2 Terrain Fusion crop ' + (index + 1) + '/' + total);
    const encoderOutputs = await segmenter.encoder.run({ [encoderInputName]: imageTensor });
    const promptPoints = buildSam2PromptPoints(candidate, prompt, cropBounds, context);
    let decoderOutputs = null;
    try {
        decoderOutputs = await segmenter.decoder.run(buildSam2DecoderFeeds(segmenter, encoderOutputs, promptPoints));
    } catch (multiPromptError) {
        const firstPositive = promptPoints.find((point) => point.label > 0) || { x: 0.5, y: 0.5, label: 1 };
        const firstNegative = promptPoints.find((point) => point.label === 0) || { x: 0, y: 0, label: -1 };
        decoderOutputs = await segmenter.decoder.run(buildSam2DecoderFeeds(segmenter, encoderOutputs, [firstPositive, firstNegative]));
    }
    return selectSam2TerrainFusionArea(decodeSam2Outputs(decoderOutputs, segmenter), candidate, prompt, cropBounds, context);
}

function buildTerrainFusionPromptCandidates(extracted, pixels, imageFeatures, message) {
    const width = Math.max(1, Math.round(toNumber(extracted && extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted && extracted.height, 1)));
    const total = width * height;
    const raw = extracted && extracted.scores || new Float32Array(total);
    const smooth = boxBlurFloat(raw, width, height, 1);
    const broad = boxBlurFloat(raw, width, height, Math.max(5, Math.round(Math.min(width, height) / 32)));
    const score = new Float32Array(total);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const index = y * width + x;
            const left = smooth[y * width + Math.max(0, x - 1)];
            const right = smooth[y * width + Math.min(width - 1, x + 1)];
            const up = smooth[Math.max(0, y - 1) * width + x];
            const down = smooth[Math.min(height - 1, y + 1) * width + x];
            const depthGradient = Math.sqrt((right - left) * (right - left) + (down - up) * (down - up));
            const localContrast = Math.abs(smooth[index] - broad[index]);
            const imageSignal = Math.max(
                imageFeatures && imageFeatures.structure ? imageFeatures.structure[index] : 0,
                imageFeatures && imageFeatures.outline ? imageFeatures.outline[index] : 0,
                imageFeatures && imageFeatures.roof ? imageFeatures.roof[index] * 0.82 : 0
            );
            score[index] = localContrast * 1.35 + depthGradient * 3.1 + imageSignal * 0.92;
        }
    }
    normalizeScores(score);
    const maxPrompts = clamp(Math.round(toNumber(message && message.maxFusionPrompts, 28)), 6, 40);
    const seeds = [];
    function addSeed(index, weight, source) {
        if (index < 0 || index >= total) return;
        const x = index % width;
        const y = Math.floor(index / width);
        if (x <= 1 || y <= 1 || x >= width - 2 || y >= height - 2) return;
        const normalizedX = (x + 0.5) / width;
        const normalizedY = (y + 0.5) / height;
        for (let seedIndex = 0; seedIndex < seeds.length; seedIndex += 1) {
            const existing = seeds[seedIndex];
            const dx = existing.x - normalizedX;
            const dy = existing.y - normalizedY;
            if (Math.sqrt(dx * dx + dy * dy) < 0.045) {
                if (weight > existing.weight) {
                    existing.index = index;
                    existing.x = normalizedX;
                    existing.y = normalizedY;
                    existing.weight = weight;
                    existing.source = source;
                }
                return;
            }
        }
        seeds.push({ index, x: normalizedX, y: normalizedY, weight, source });
    }
    const cols = clamp(Math.round(width / 128), 4, 9);
    const rows = clamp(Math.round(height / 128), 4, 9);
    for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
            const x0 = Math.floor(col * width / cols);
            const x1 = Math.max(x0 + 1, Math.floor((col + 1) * width / cols));
            const y0 = Math.floor(row * height / rows);
            const y1 = Math.max(y0 + 1, Math.floor((row + 1) * height / rows));
            let bestIndex = -1;
            let bestScore = -Infinity;
            const step = Math.max(1, Math.round(Math.sqrt((x1 - x0) * (y1 - y0) / 96)));
            for (let y = y0; y < y1; y += step) {
                for (let x = x0; x < x1; x += step) {
                    const index = clamp(y, 0, height - 1) * width + clamp(x, 0, width - 1);
                    const centerBias = 1 - Math.min(1, Math.sqrt(Math.pow((x - (x0 + x1) / 2) / Math.max(1, x1 - x0), 2) + Math.pow((y - (y0 + y1) / 2) / Math.max(1, y1 - y0), 2)));
                    const value = score[index] + centerBias * 0.08;
                    if (value > bestScore) {
                        bestScore = value;
                        bestIndex = index;
                    }
                }
            }
            if (bestScore > 0.22) addSeed(bestIndex, bestScore, 'grid');
        }
    }
    findLocalPeakCandidates(score, width, height, 0.48, maxPrompts * 5).forEach((peak) => {
        addSeed(peak.index, peak.score + 0.08, 'saliency');
    });
    seeds.sort((a, b) => b.weight - a.weight);
    return seeds.slice(0, maxPrompts).map((seed, index) => {
        const depth = clamp(toNumber(raw[seed.index], 0), 0, 1);
        const baseSize = clamp(0.11 + (1 - clamp(seed.weight, 0, 1)) * 0.055, 0.065, 0.18);
        const aspect = width > height ? { x: baseSize, y: baseSize * width / height } : { x: baseSize * height / width, y: baseSize };
        const bounds = sanitizeNormalizedRegion({
            minX: seed.x - aspect.x / 2,
            minY: seed.y - aspect.y / 2,
            maxX: seed.x + aspect.x / 2,
            maxY: seed.y + aspect.y / 2
        });
        const promptBox = expandNormalizedBounds(bounds, 0.045);
        const center = { x: roundNorm(seed.x), y: roundNorm(seed.y), label: 1 };
        return {
            points: buildBoxPolygonFromNormalizedBounds(bounds),
            centroid: { x: center.x, y: center.y },
            altitudeM: getTerrainFusionAltitude(depth, 'positive', message),
            confidence: Math.round(clamp(seed.weight, 0.24, 0.92) * 100) / 100,
            source: 'terrain-fusion-prompt',
            featureLabel: 'terrain surface',
            samPromptBox: promptBox,
            samPromptPoints: [center].concat(buildPromptNegativesAroundBounds(bounds, promptBox, center, 5)),
            fusionSeedSource: seed.source,
            fusionSeedScore: Math.round(seed.weight * 1000) / 1000
        };
    });
}

function normalizeTerrainFusionFallbackArea(area, extracted, message, backend) {
    if (!area || !Array.isArray(area.points) || area.points.length < 3) return null;
    const bounds = polygonBounds(area.points);
    const centerX = (bounds.minX + bounds.maxX) / 2;
    const centerY = (bounds.minY + bounds.maxY) / 2;
    const depth = getTerrainFusionDepthAt(extracted, centerX, centerY);
    const outside = getTerrainFusionOutsideDepth(extracted, bounds);
    const terrainType = depth - outside < -0.018 ? 'depression' : 'positive';
    const depthSupport = clamp(Math.abs(depth - outside) / 0.045, 0, 1);
    const confidence = clamp(toNumber(area.confidence, 0.45) * 0.64 + depthSupport * 0.36, 0.08, 0.92);
    if (confidence < 0.3) return null;
    const confidenceLabel = getTerrainFusionConfidenceLabel(confidence);
    const altitudeM = getTerrainFusionAltitude(depth, terrainType, message);
    return Object.assign({}, area, {
        altitudeM,
        label: 'Fusion ' + confidenceLabel + ' ' + (terrainType === 'depression' ? 'depression ' : 'surface ') + formatSignedMeters(altitudeM),
        confidence: Math.round(confidence * 100) / 100,
        confidenceLabel,
        terrainType,
        source: 'terrain-fusion',
        fusionBackend: backend || ''
    });
}

async function generateTerrainFusionSuggestions(message) {
    const startedAt = nowMs();
    const requestId = String(message && message.requestId || '');
    const extracted = extractDepthScoresFromRawDepthMap(message && message.rawDepthMap);
    const pixels = await readInputPixels(message);
    const imageFeatures = buildImageFeatureFields(pixels, extracted.width, extracted.height);
    const candidates = buildTerrainFusionPromptCandidates(extracted, pixels, imageFeatures, message);
    const maxAreas = clamp(Math.round(toNumber(message && message.maxAreas, 48)), 1, 96);
    const context = {
        qualityMode: 'faithful',
        edgePrecision: 'sam2',
        maxAreas,
        maxFusionPrompts: candidates.length,
        width: extracted.width,
        height: extracted.height,
        imageFeatures,
        samPixels: pixels,
        extracted,
        message
    };
    const diagnostics = {
        modelBackend: '',
        modelUsed: '',
        promptCount: candidates.length,
        maskCandidateCount: 0,
        acceptedCount: 0,
        rejectedMaskCount: 0,
        rejectedLeakRiskCount: 0,
        fallbackUsed: false,
        fallbackReason: ''
    };
    let areas = [];
    let warnings = [];
    try {
        const segmenter = await loadSam2Segmenter(requestId);
        diagnostics.modelBackend = segmenter.backend || 'sam2-webgpu';
        diagnostics.modelUsed = segmenter.modelId || SAM2_MODEL_ID;
        for (let index = 0; index < candidates.length && areas.length < maxAreas; index += 1) {
            try {
                const area = await runSam2TerrainFusionCandidate(segmenter, pixels, candidates[index], context, requestId, index, candidates.length);
                diagnostics.maskCandidateCount += 1;
                if (area && !isDuplicateArea(area, areas)) areas.push(area);
                else diagnostics.rejectedMaskCount += 1;
            } catch (error) {
                diagnostics.rejectedMaskCount += 1;
            }
        }
        if (!areas.length) {
            throw new Error('SAM2_TERRAIN_FUSION_NO_MASKS');
        }
    } catch (error) {
        diagnostics.fallbackUsed = true;
        diagnostics.fallbackReason = String(error && error.message || error || 'SAM2_TERRAIN_FUSION_FAILED');
        warnings.push('SAM2 Terrain Fusion unavailable; trying SlimSAM fallback.');
        let imageUrl = '';
        try {
            imageUrl = await pixelsToObjectUrl(pixels);
            const slim = await refineFeatureAreasWithSlimSam(imageUrl, candidates, context, requestId);
            diagnostics.modelBackend = slim.backend || 'slimsam-webgpu';
            diagnostics.modelUsed = slim.modelId || SAM_FEATURE_MODEL_ID;
            diagnostics.maskCandidateCount = candidates.length;
            areas = (Array.isArray(slim.areas) ? slim.areas : [])
                .map((area) => normalizeTerrainFusionFallbackArea(area, extracted, message, diagnostics.modelBackend))
                .filter(Boolean);
            warnings = warnings.concat(Array.isArray(slim.warnings) ? slim.warnings : []);
        } catch (fallbackError) {
            diagnostics.modelBackend = 'failed';
            diagnostics.modelUsed = '';
            diagnostics.fallbackReason += '; ' + String(fallbackError && fallbackError.message || fallbackError || 'SLIMSAM_TERRAIN_FUSION_FAILED');
            warnings.push('SAM2/SlimSAM Terrain Fusion failed.');
        } finally {
            if (imageUrl) {
                try {
                    URL.revokeObjectURL(imageUrl);
                } catch (error) {
                }
            }
        }
    }
    const merged = mergeAreas(areas, [], maxAreas).map((area) => Object.assign({}, area, {
        source: 'terrain-fusion',
        confidenceLabel: area.confidenceLabel || getTerrainFusionConfidenceLabel(area.confidence),
        terrainType: area.terrainType || 'positive'
    }));
    diagnostics.acceptedCount = merged.length;
    diagnostics.rejectedMaskCount = Math.max(0, diagnostics.rejectedMaskCount + candidates.length - diagnostics.maskCandidateCount);
    const finishedAt = nowMs();
    return {
        backend: diagnostics.modelBackend || 'terrain-fusion-unavailable',
        model: diagnostics.modelUsed || '',
        width: extracted.width,
        height: extracted.height,
        heightAreas: [],
        terrainFusionSuggestions: merged,
        terrainFusionDiagnostics: diagnostics,
        terrainFusionPreview: null,
        rawDepthMap: buildRawDepthMap(extracted),
        diagnostics: {
            qualityMode: 'faithful',
            faithfulDepthExtractor: 'terrain-fusion',
            terrainFusionDiagnostics: diagnostics,
            analysisSize: message && message.analysisSize || {
                inputWidth: pixels.width,
                inputHeight: pixels.height,
                depthWidth: extracted.width,
                depthHeight: extracted.height,
                analysisMaxDimension: Math.max(pixels.width, pixels.height)
            }
        },
        timings: {
            totalMs: Math.round(finishedAt - startedAt),
            terrainFusionMs: Math.round(finishedAt - startedAt)
        },
        warnings
    };
}

function sanitizeDeepHeightmapLevels(message) {
    const rawLevels = Array.isArray(message && message.levelsM) ? message.levelsM : [];
    const levels = rawLevels.map((value) => Math.round(toNumber(value, 0) * 100) / 100).filter((value) => Number.isFinite(value));
    if (levels.length >= 2) return levels.slice(0, 256);
    const ground = toNumber(message && message.groundHeightM, 0);
    const max = toNumber(message && message.maxHeightM, 12);
    const rawMin = Number(message && message.minHeightM);
    const min = Number.isFinite(rawMin) ? rawMin : ground - Math.max(1, Math.abs(max - ground) * 0.5);
    const count = clamp(Math.round(toNumber(message && message.depthLevels, 12)), 2, 64);
    const output = [];
    for (let index = 0; index < count; index += 1) {
        const t = count <= 1 ? 0 : index / (count - 1);
        output.push(Math.round((min + (max - min) * t) * 100) / 100);
    }
    return output;
}

function getNearestHeightmapLevelIndex(levels, altitudeM) {
    let best = 0;
    let bestDistance = Infinity;
    for (let index = 0; index < levels.length; index += 1) {
        const distance = Math.abs(toNumber(levels[index], 0) - toNumber(altitudeM, 0));
        if (distance < bestDistance) {
            bestDistance = distance;
            best = index;
        }
    }
    return clamp(best, 0, Math.max(0, levels.length - 1));
}

function isNormalizedPointInPolygon(x, y, polygon) {
    if (!Array.isArray(polygon) || polygon.length < 3) return false;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
        const pi = polygon[i] || {};
        const pj = polygon[j] || {};
        const xi = clamp(toNumber(pi.x, 0), 0, 1);
        const yi = clamp(toNumber(pi.y, 0), 0, 1);
        const xj = clamp(toNumber(pj.x, 0), 0, 1);
        const yj = clamp(toNumber(pj.y, 0), 0, 1);
        const intersects = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / Math.max(0.000001, yj - yi) + xi);
        if (intersects) inside = !inside;
    }
    return inside;
}

function buildDeepHeightmapPromptCandidates(extracted, pixels, imageFeatures, message) {
    const width = Math.max(1, Math.round(toNumber(extracted && extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted && extracted.height, 1)));
    const total = width * height;
    const raw = extracted && extracted.scores || new Float32Array(total);
    const smooth = boxBlurFloat(raw, width, height, 1);
    const broad = boxBlurFloat(raw, width, height, Math.max(5, Math.round(Math.min(width, height) / 30)));
    const score = new Float32Array(total);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const index = y * width + x;
            const left = smooth[y * width + Math.max(0, x - 1)];
            const right = smooth[y * width + Math.min(width - 1, x + 1)];
            const up = smooth[Math.max(0, y - 1) * width + x];
            const down = smooth[Math.min(height - 1, y + 1) * width + x];
            const depthGradient = Math.sqrt((right - left) * (right - left) + (down - up) * (down - up));
            const localContrast = Math.abs(smooth[index] - broad[index]);
            const featureSignal = Math.max(
                imageFeatures && imageFeatures.structure ? imageFeatures.structure[index] : 0,
                imageFeatures && imageFeatures.outline ? imageFeatures.outline[index] : 0,
                imageFeatures && imageFeatures.roof ? imageFeatures.roof[index] * 0.72 : 0
            );
            const roadPenalty = imageFeatures && imageFeatures.road ? imageFeatures.road[index] * 0.16 : 0;
            score[index] = localContrast * 1.15 + depthGradient * 2.8 + featureSignal * 1.05 - roadPenalty;
        }
    }
    normalizeScores(score);
    const maxPrompts = clamp(Math.round(toNumber(message && message.maxDeepHeightmapPrompts, message && message.maxFusionPrompts || 72)), 12, 96);
    const seeds = [];
    function addSeed(index, weight, source, scale) {
        if (index < 0 || index >= total) return;
        const x = index % width;
        const y = Math.floor(index / width);
        if (x <= 1 || y <= 1 || x >= width - 2 || y >= height - 2) return;
        const normalizedX = (x + 0.5) / width;
        const normalizedY = (y + 0.5) / height;
        const minDistance = source === 'dense-grid' ? 0.026 : 0.038;
        for (let seedIndex = 0; seedIndex < seeds.length; seedIndex += 1) {
            const existing = seeds[seedIndex];
            const dx = existing.x - normalizedX;
            const dy = existing.y - normalizedY;
            if (Math.sqrt(dx * dx + dy * dy) < minDistance) {
                if (weight > existing.weight) {
                    existing.index = index;
                    existing.x = normalizedX;
                    existing.y = normalizedY;
                    existing.weight = weight;
                    existing.source = source;
                    existing.scale = scale;
                }
                return;
            }
        }
        seeds.push({ index, x: normalizedX, y: normalizedY, weight, source, scale });
    }
    [4, 6, 8, 11].forEach((grid) => {
        const cols = clamp(Math.round(grid * Math.sqrt(width / Math.max(1, height))), 3, 14);
        const rows = clamp(Math.round(grid * Math.sqrt(height / Math.max(1, width))), 3, 14);
        for (let row = 0; row < rows; row += 1) {
            for (let col = 0; col < cols; col += 1) {
                const x0 = Math.floor(col * width / cols);
                const x1 = Math.max(x0 + 1, Math.floor((col + 1) * width / cols));
                const y0 = Math.floor(row * height / rows);
                const y1 = Math.max(y0 + 1, Math.floor((row + 1) * height / rows));
                let bestIndex = -1;
                let bestScore = -Infinity;
                const step = Math.max(1, Math.round(Math.sqrt((x1 - x0) * (y1 - y0) / 128)));
                for (let y = y0; y < y1; y += step) {
                    for (let x = x0; x < x1; x += step) {
                        const index = clamp(y, 0, height - 1) * width + clamp(x, 0, width - 1);
                        const centerBias = 1 - Math.min(1, Math.sqrt(Math.pow((x - (x0 + x1) / 2) / Math.max(1, x1 - x0), 2) + Math.pow((y - (y0 + y1) / 2) / Math.max(1, y1 - y0), 2)));
                        const value = score[index] + centerBias * 0.08;
                        if (value > bestScore) {
                            bestScore = value;
                            bestIndex = index;
                        }
                    }
                }
                if (bestScore > 0.16) addSeed(bestIndex, bestScore, 'dense-grid', grid);
            }
        }
    });
    findLocalPeakCandidates(score, width, height, 0.36, maxPrompts * 5).forEach((peak) => {
        addSeed(peak.index, peak.score + 0.08, 'saliency', 7);
    });
    seeds.sort((a, b) => b.weight - a.weight);
    return seeds.slice(0, maxPrompts).map((seed) => {
        const depth = clamp(toNumber(raw[seed.index], 0), 0, 1);
        const baseSize = clamp(0.08 + (1 - clamp(seed.weight, 0, 1)) * 0.065 + (seed.scale || 7) * 0.002, 0.055, 0.18);
        const aspect = width > height ? { x: baseSize, y: baseSize * width / height } : { x: baseSize * height / width, y: baseSize };
        const bounds = sanitizeNormalizedRegion({
            minX: seed.x - aspect.x / 2,
            minY: seed.y - aspect.y / 2,
            maxX: seed.x + aspect.x / 2,
            maxY: seed.y + aspect.y / 2
        });
        const promptBox = expandNormalizedBounds(bounds, 0.055);
        const center = { x: roundNorm(seed.x), y: roundNorm(seed.y), label: 1 };
        return {
            points: buildBoxPolygonFromNormalizedBounds(bounds),
            centroid: { x: center.x, y: center.y },
            altitudeM: getTerrainFusionAltitude(depth, 'positive', message),
            confidence: Math.round(clamp(seed.weight, 0.2, 0.94) * 100) / 100,
            source: 'deep-heightmap-prompt',
            featureLabel: 'terrain surface',
            samPromptBox: promptBox,
            samPromptPoints: [center].concat(buildPromptNegativesAroundBounds(bounds, promptBox, center, 6)),
            fusionSeedSource: seed.source,
            fusionSeedScore: Math.round(seed.weight * 1000) / 1000
        };
    });
}

function buildHeightmapProposalFromAreas(areas, extracted, message) {
    const width = Math.max(1, Math.round(toNumber(extracted && extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted && extracted.height, 1)));
    const levels = sanitizeDeepHeightmapLevels(message);
    const groundHeight = toNumber(message && message.groundHeightM, 0);
    const groundIndex = getNearestHeightmapLevelIndex(levels, groundHeight);
    const total = width * height;
    const data = new Uint8ClampedArray(total);
    const confidenceData = new Uint8ClampedArray(total);
    data.fill(groundIndex);
    const sorted = (Array.isArray(areas) ? areas : []).slice().sort((a, b) => {
        if (toNumber(b.confidence, 0) !== toNumber(a.confidence, 0)) return toNumber(b.confidence, 0) - toNumber(a.confidence, 0);
        return polygonArea(b.points) - polygonArea(a.points);
    });
    let acceptedAreaCount = 0;
    let rejectedBackgroundCount = 0;
    sorted.forEach((area) => {
        const points = Array.isArray(area && area.points) ? area.points : [];
        if (points.length < 3) return;
        const bounds = polygonBounds(points);
        const normalizedArea = polygonArea(points);
        if (normalizedArea <= 0.00001 || normalizedArea > 0.42) return;
        const edgeTouch = (bounds.minX <= 0.004 ? 1 : 0) + (bounds.maxX >= 0.996 ? 1 : 0) + (bounds.minY <= 0.004 ? 1 : 0) + (bounds.maxY >= 0.996 ? 1 : 0);
        if (edgeTouch >= 2 && normalizedArea > 0.018 && toNumber(area.confidence, 0) < 0.82) {
            rejectedBackgroundCount += 1;
            return;
        }
        const levelIndex = getNearestHeightmapLevelIndex(levels, toNumber(area.altitudeM, groundHeight));
        if (levelIndex === groundIndex && String(area.terrainType || '') !== 'depression') return;
        const confidence = clamp(Math.round(toNumber(area.confidence, 0.5) * 255), 1, 255);
        const minX = clamp(Math.floor(bounds.minX * width), 0, width - 1);
        const maxX = clamp(Math.ceil(bounds.maxX * width), minX, width - 1);
        const minY = clamp(Math.floor(bounds.minY * height), 0, height - 1);
        const maxY = clamp(Math.ceil(bounds.maxY * height), minY, height - 1);
        let changed = 0;
        for (let y = minY; y <= maxY; y += 1) {
            const normalizedY = (y + 0.5) / height;
            for (let x = minX; x <= maxX; x += 1) {
                const normalizedX = (x + 0.5) / width;
                if (!isNormalizedPointInPolygon(normalizedX, normalizedY, points)) continue;
                const index = y * width + x;
                if (confidence < confidenceData[index]) continue;
                data[index] = levelIndex;
                confidenceData[index] = confidence;
                changed += 1;
            }
        }
        if (changed) acceptedAreaCount += 1;
    });
    let proposedPixelCount = 0;
    let highConfidencePixelCount = 0;
    for (let index = 0; index < total; index += 1) {
        if (!confidenceData[index]) continue;
        proposedPixelCount += 1;
        if (confidenceData[index] >= 176) highConfidencePixelCount += 1;
    }
    return {
        width,
        height,
        levelsM: levels,
        groundIndex,
        format: 'u8-level-index',
        data,
        confidenceData,
        proposedPixelCount,
        highConfidencePixelCount,
        acceptedAreaCount,
        rejectedBackgroundCount
    };
}

async function generateSemanticHeightmapProposal(message) {
    const startedAt = nowMs();
    const requestId = String(message && message.requestId || '');
    const extracted = extractDepthScoresFromRawDepthMap(message && message.rawDepthMap);
    const pixels = await readInputPixels(message);
    let imageFeatures = buildImageFeatureFields(pixels, extracted.width, extracted.height);
    const diagnostics = {
        extractor: 'semantic-terrain-v1',
        detectorBackend: '',
        detectorModel: '',
        detectorCandidateCount: 0,
        detectorTileCount: 0,
        detectorTileFailures: 0,
        dinoBackend: '',
        dinoModel: '',
        dinoUsed: false,
        dinoFallbackReason: '',
        samBackend: '',
        samModel: '',
        maskCandidateCount: 0,
        acceptedMaskCount: 0,
        rejectedMaskCount: 0,
        positiveMaskCount: 0,
        negativeMaskCount: 0,
        ignoredMaskCount: 0,
        boundaryMaskCount: 0,
        boxFallbackAccepted: 0,
        visualFallbackCandidateCount: 0,
        visualFallbackAccepted: 0,
        proposedPixelCount: 0,
        highConfidencePixelCount: 0,
        classCounts: {},
        classPixelCounts: {},
        classSummary: '',
        fallbackUsed: false,
        fallbackReason: ''
    };
    const warnings = [];
    try {
        const dinoFields = await buildDinoFeatureFields(pixels, extracted.width, extracted.height, requestId);
        imageFeatures = blendDinoFeatureFields(imageFeatures, dinoFields);
        diagnostics.dinoBackend = dinoFields.backend || '';
        diagnostics.dinoModel = dinoFields.modelId || DINO_FEATURE_MODEL_ID;
        diagnostics.dinoUsed = true;
    } catch (error) {
        diagnostics.dinoFallbackReason = String(error && error.message || error || 'DINO_UNAVAILABLE');
        warnings.push('DINOv2 visual features unavailable; semantic proposal used detector/SAM/depth only.');
    }
    let imageUrl = '';
    let semantic = null;
    try {
        imageUrl = await pixelsToObjectUrl(pixels);
        const context = {
            qualityMode: 'faithful',
            edgePrecision: 'sam2',
            width: extracted.width,
            height: extracted.height,
            imageFeatures,
            depthScores: extracted.scores,
            extracted,
            samPixels: pixels,
            minHeightM: message && message.minHeightM,
            groundHeightM: message && message.groundHeightM,
            maxHeightM: message && message.maxHeightM,
            message
        };
        semantic = await detectSemanticTerrainDetections(pixels, imageUrl, context, requestId);
        diagnostics.detectorBackend = semantic.backend || '';
        diagnostics.detectorModel = semantic.modelId || '';
        diagnostics.detectorCandidateCount = Array.isArray(semantic.detections) ? semantic.detections.length : 0;
        diagnostics.detectorTileCount = semantic.tileCount || 0;
        diagnostics.detectorTileFailures = semantic.tileFailures || 0;
        diagnostics.classCounts = Object.assign({}, semantic.byClass || {});
        warnings.push.apply(warnings, Array.isArray(semantic.warnings) ? semantic.warnings : []);
        const detections = Array.isArray(semantic.detections) ? semantic.detections : [];
        const ignoreDetections = detections.filter((detection) => detection.semanticCategory === 'ignore');
        const heightCandidates = [];
        const ignoreAreas = [];
        const boundaryAreas = [];
        detections.forEach((detection) => {
            const candidate = buildSemanticTerrainCandidate(detection, context, ignoreDetections);
            if (!candidate) return;
            if (detection.semanticCategory === 'ignore') {
                ignoreAreas.push(candidate);
            } else if (detection.semanticCategory === 'boundary') {
                boundaryAreas.push(candidate);
            } else {
                heightCandidates.push(candidate);
            }
        });
        diagnostics.ignoredMaskCount = ignoreAreas.length;
        diagnostics.boundaryMaskCount = boundaryAreas.length;
        const maxAreas = clamp(Math.round(toNumber(message && message.maxSemanticAreas, message && message.maxAreas || 96)), 8, 128);
        let visualFallbackCandidates = [];
        if (!heightCandidates.length) {
            visualFallbackCandidates = buildSemanticVisualFallbackCandidates(extracted, pixels, imageFeatures, message, context, Math.min(maxAreas, 72));
            diagnostics.visualFallbackCandidateCount = visualFallbackCandidates.length;
            if (visualFallbackCandidates.length) {
                diagnostics.fallbackUsed = true;
                diagnostics.fallbackReason = diagnostics.fallbackReason
                    ? diagnostics.fallbackReason + '; semantic visual fallback candidates ' + visualFallbackCandidates.length
                    : 'semantic visual fallback candidates ' + visualFallbackCandidates.length;
                warnings.push('Semantic detector found no terrain classes; visual/depth fallback added low-confidence review candidates.');
            }
        }
        const limitedCandidates = mergeDetectorFeatureCandidates(heightCandidates.concat(visualFallbackCandidates), Math.min(maxAreas, 96));
        diagnostics.maskCandidateCount = limitedCandidates.length;
        const samContext = Object.assign({}, context, {
            maxAreas,
            maxFusionPrompts: limitedCandidates.length
        });
        let areas = [];
        try {
            const segmenter = await loadSam2Segmenter(requestId);
            diagnostics.samBackend = segmenter.backend || 'sam2-webgpu';
            diagnostics.samModel = segmenter.modelId || SAM2_MODEL_ID;
            for (let index = 0; index < limitedCandidates.length && areas.length < maxAreas; index += 1) {
                try {
                    const candidate = limitedCandidates[index];
                    const area = await runSam2TerrainFusionCandidate(segmenter, pixels, candidate, samContext, requestId, index, limitedCandidates.length);
                    const normalized = normalizeSemanticTerrainArea(area, candidate, context, diagnostics.samBackend);
                    if (normalized && !isDuplicateArea(normalized, areas)) areas.push(normalized);
                    else diagnostics.rejectedMaskCount += 1;
                } catch (error) {
                    diagnostics.rejectedMaskCount += 1;
                }
            }
            if (!areas.length && limitedCandidates.length) throw new Error('SEMANTIC_SAM2_NO_MASKS');
        } catch (error) {
            diagnostics.fallbackUsed = true;
            diagnostics.fallbackReason = String(error && error.message || error || 'SEMANTIC_SAM2_FAILED');
            warnings.push('SAM2 semantic segmentation unavailable; trying SlimSAM fallback.');
            try {
                const slim = await refineFeatureAreasWithSlimSam(imageUrl, limitedCandidates, samContext, requestId);
                diagnostics.samBackend = slim.backend || 'slimsam-webgpu';
                diagnostics.samModel = slim.modelId || SAM_FEATURE_MODEL_ID;
                warnings.push.apply(warnings, Array.isArray(slim.warnings) ? slim.warnings : []);
                areas = (Array.isArray(slim.areas) ? slim.areas : []).map((area) => {
                    const candidate = findBestSemanticCandidateForArea(area, limitedCandidates);
                    return normalizeSemanticTerrainArea(area, candidate, context, diagnostics.samBackend);
                }).filter(Boolean);
                diagnostics.rejectedMaskCount += Math.max(0, limitedCandidates.length - areas.length);
            } catch (fallbackError) {
                diagnostics.samBackend = diagnostics.samBackend || 'failed';
                diagnostics.fallbackReason += '; ' + String(fallbackError && fallbackError.message || fallbackError || 'SEMANTIC_SLIMSAM_FAILED');
                warnings.push('SAM2/SlimSAM semantic proposal failed.');
                areas = [];
            }
        }
        const fallback = buildSemanticBoxFallbackAreas(
            limitedCandidates,
            areas,
            Math.min(maxAreas, Math.max(areas.length + 8, Math.ceil(limitedCandidates.length * 0.65)))
        );
        areas = fallback.areas;
        diagnostics.boxFallbackAccepted = fallback.accepted;
        diagnostics.visualFallbackAccepted = areas.filter((area) => String(area && area.source || '') === 'semantic-visual-fallback' || area && area.semanticClassId === 'unclassified-terrain').length;
        if (fallback.accepted) {
            diagnostics.fallbackUsed = true;
            diagnostics.fallbackReason = diagnostics.fallbackReason
                ? diagnostics.fallbackReason + '; semantic detector box fallback accepted ' + fallback.accepted
                : 'semantic detector box fallback accepted ' + fallback.accepted;
            warnings.push('Semantic detector fallback added reviewable low-confidence terrain boxes where SAM masks were unavailable.');
        }
        if (!areas.length) {
            const lastChanceCandidates = buildSemanticVisualFallbackCandidates(extracted, pixels, imageFeatures, message, context, Math.min(maxAreas, 72));
            diagnostics.visualFallbackCandidateCount = Math.max(diagnostics.visualFallbackCandidateCount, lastChanceCandidates.length);
            const lastChance = buildSemanticBoxFallbackAreas(lastChanceCandidates, [], Math.min(maxAreas, 48));
            areas = lastChance.areas;
            diagnostics.visualFallbackAccepted = lastChance.accepted;
            diagnostics.boxFallbackAccepted += lastChance.accepted;
            if (lastChance.accepted) {
                diagnostics.fallbackUsed = true;
                diagnostics.fallbackReason = diagnostics.fallbackReason
                    ? diagnostics.fallbackReason + '; last-chance visual/depth fallback accepted ' + lastChance.accepted
                    : 'last-chance visual/depth fallback accepted ' + lastChance.accepted;
                warnings.push('Last-chance visual/depth fallback created reviewable unclassified terrain suggestions.');
            }
        }
        const merged = mergeAreas(areas, [], maxAreas).map((area) => Object.assign({}, area, {
            source: area.source || 'semantic-terrain',
            confidenceLabel: area.confidenceLabel || getTerrainFusionConfidenceLabel(area.confidence)
        }));
        const proposal = buildSemanticHeightmapProposalFromAreas(merged, ignoreAreas, extracted, message);
        diagnostics.acceptedMaskCount = proposal.acceptedAreaCount;
        diagnostics.positiveMaskCount = merged.filter((area) => area.semanticCategory !== 'negative').length;
        diagnostics.negativeMaskCount = merged.filter((area) => area.semanticCategory === 'negative').length;
        diagnostics.proposedPixelCount = proposal.proposedPixelCount;
        diagnostics.highConfidencePixelCount = proposal.highConfidencePixelCount;
        diagnostics.classPixelCounts = Object.assign({}, proposal.semanticClassCounts || {});
        diagnostics.classSummary = formatSemanticTerrainClassSummary(diagnostics.classCounts);
        const finishedAt = nowMs();
        return {
            backend: [diagnostics.detectorBackend, diagnostics.samBackend, diagnostics.dinoUsed ? diagnostics.dinoBackend : 'no-dino'].filter(Boolean).join('+') || 'semantic-terrain-unavailable',
            model: [diagnostics.detectorModel, diagnostics.samModel, diagnostics.dinoUsed ? diagnostics.dinoModel : ''].filter(Boolean).join('+'),
            width: extracted.width,
            height: extracted.height,
            heightAreas: [],
            heightmapProposal: proposal,
            heightmapProposalDiagnostics: diagnostics,
            semanticTerrainDiagnostics: diagnostics,
            semanticClassMasks: {
                width: extracted.width,
                height: extracted.height,
                format: 'u8-semantic-class-index',
                data: proposal.classData,
                classMap: getSemanticTerrainClassMap(),
                classCounts: diagnostics.classCounts,
                classPixelCounts: diagnostics.classPixelCounts
            },
            rawDepthMap: buildRawDepthMap(extracted),
            diagnostics: {
                qualityMode: 'faithful',
                faithfulDepthExtractor: 'semantic-terrain-v1',
                semanticTerrainDiagnostics: diagnostics,
                heightmapProposalDiagnostics: diagnostics,
                analysisSize: message && message.analysisSize || {
                    inputWidth: pixels.width,
                    inputHeight: pixels.height,
                    depthWidth: extracted.width,
                    depthHeight: extracted.height,
                    analysisMaxDimension: Math.max(pixels.width, pixels.height)
                }
            },
            timings: {
                totalMs: Math.round(finishedAt - startedAt),
                semanticHeightmapProposalMs: Math.round(finishedAt - startedAt)
            },
            warnings
        };
    } finally {
        if (imageUrl) {
            try {
                URL.revokeObjectURL(imageUrl);
            } catch (error) {
            }
        }
    }
}

async function generateDeepHeightmapProposal(message) {
    const startedAt = nowMs();
    const requestId = String(message && message.requestId || '');
    const extracted = extractDepthScoresFromRawDepthMap(message && message.rawDepthMap);
    const pixels = await readInputPixels(message);
    let imageFeatures = buildImageFeatureFields(pixels, extracted.width, extracted.height);
    const diagnostics = {
        modelBackend: '',
        modelUsed: '',
        dinoBackend: '',
        dinoModel: '',
        dinoUsed: false,
        dinoFallbackReason: '',
        promptCount: 0,
        maskCandidateCount: 0,
        acceptedMaskCount: 0,
        rejectedMaskCount: 0,
        rejectedBackgroundCount: 0,
        proposedPixelCount: 0,
        highConfidencePixelCount: 0,
        fallbackUsed: false,
        fallbackReason: ''
    };
    const warnings = [];
    try {
        const dinoFields = await buildDinoFeatureFields(pixels, extracted.width, extracted.height, requestId);
        imageFeatures = blendDinoFeatureFields(imageFeatures, dinoFields);
        diagnostics.dinoBackend = dinoFields.backend || '';
        diagnostics.dinoModel = dinoFields.modelId || DINO_FEATURE_MODEL_ID;
        diagnostics.dinoUsed = true;
    } catch (error) {
        diagnostics.dinoFallbackReason = String(error && error.message || error || 'DINO_UNAVAILABLE');
        warnings.push('DINOv2 visual features unavailable; using image/depth/SAM scoring.');
    }
    const maxAreas = clamp(Math.round(toNumber(message && message.maxAreas, 96)), 8, 128);
    const candidates = buildDeepHeightmapPromptCandidates(extracted, pixels, imageFeatures, Object.assign({}, message || {}, {
        maxDeepHeightmapPrompts: toNumber(message && message.maxDeepHeightmapPrompts, 72)
    }));
    diagnostics.promptCount = candidates.length;
    const context = {
        qualityMode: 'faithful',
        edgePrecision: 'sam2',
        maxAreas,
        maxFusionPrompts: candidates.length,
        width: extracted.width,
        height: extracted.height,
        imageFeatures,
        samPixels: pixels,
        extracted,
        message
    };
    let areas = [];
    try {
        const segmenter = await loadSam2Segmenter(requestId);
        diagnostics.modelBackend = segmenter.backend || 'sam2-webgpu';
        diagnostics.modelUsed = segmenter.modelId || SAM2_MODEL_ID;
        for (let index = 0; index < candidates.length && areas.length < maxAreas; index += 1) {
            try {
                const area = await runSam2TerrainFusionCandidate(segmenter, pixels, candidates[index], context, requestId, index, candidates.length);
                diagnostics.maskCandidateCount += 1;
                if (area && !isDuplicateArea(area, areas)) areas.push(area);
                else diagnostics.rejectedMaskCount += 1;
            } catch (error) {
                diagnostics.rejectedMaskCount += 1;
            }
        }
        if (!areas.length) throw new Error('SAM2_DEEP_HEIGHTMAP_NO_MASKS');
    } catch (error) {
        diagnostics.fallbackUsed = true;
        diagnostics.fallbackReason = String(error && error.message || error || 'SAM2_DEEP_HEIGHTMAP_FAILED');
        warnings.push('SAM2 deep heightmap proposal unavailable; trying SlimSAM fallback.');
        let imageUrl = '';
        try {
            imageUrl = await pixelsToObjectUrl(pixels);
            const slim = await refineFeatureAreasWithSlimSam(imageUrl, candidates, context, requestId);
            diagnostics.modelBackend = slim.backend || 'slimsam-webgpu';
            diagnostics.modelUsed = slim.modelId || SAM_FEATURE_MODEL_ID;
            diagnostics.maskCandidateCount = candidates.length;
            areas = (Array.isArray(slim.areas) ? slim.areas : [])
                .map((area) => normalizeTerrainFusionFallbackArea(area, extracted, message, diagnostics.modelBackend))
                .filter(Boolean);
            warnings.push.apply(warnings, Array.isArray(slim.warnings) ? slim.warnings : []);
        } catch (fallbackError) {
            diagnostics.modelBackend = diagnostics.modelBackend || 'failed';
            diagnostics.fallbackReason += '; ' + String(fallbackError && fallbackError.message || fallbackError || 'SLIMSAM_DEEP_HEIGHTMAP_FAILED');
            warnings.push('SAM2/SlimSAM deep heightmap proposal failed.');
        } finally {
            if (imageUrl) {
                try {
                    URL.revokeObjectURL(imageUrl);
                } catch (error) {
                }
            }
        }
    }
    const merged = mergeAreas(areas, [], maxAreas).map((area) => Object.assign({}, area, {
        source: 'deep-heightmap-proposal',
        confidenceLabel: area.confidenceLabel || getTerrainFusionConfidenceLabel(area.confidence),
        terrainType: area.terrainType || 'positive'
    }));
    const proposal = buildHeightmapProposalFromAreas(merged, extracted, message);
    diagnostics.acceptedMaskCount = proposal.acceptedAreaCount;
    diagnostics.rejectedBackgroundCount = proposal.rejectedBackgroundCount;
    diagnostics.rejectedMaskCount = Math.max(0, diagnostics.rejectedMaskCount + candidates.length - diagnostics.maskCandidateCount);
    diagnostics.proposedPixelCount = proposal.proposedPixelCount;
    diagnostics.highConfidencePixelCount = proposal.highConfidencePixelCount;
    const finishedAt = nowMs();
    return {
        backend: [diagnostics.modelBackend, diagnostics.dinoUsed ? diagnostics.dinoBackend : 'no-dino'].filter(Boolean).join('+') || 'deep-heightmap-unavailable',
        model: [diagnostics.modelUsed, diagnostics.dinoUsed ? diagnostics.dinoModel : ''].filter(Boolean).join('+'),
        width: extracted.width,
        height: extracted.height,
        heightAreas: [],
        heightmapProposal: proposal,
        heightmapProposalDiagnostics: diagnostics,
        rawDepthMap: buildRawDepthMap(extracted),
        diagnostics: {
            qualityMode: 'faithful',
            faithfulDepthExtractor: 'deep-heightmap-proposal-v1',
            heightmapProposalDiagnostics: diagnostics,
            analysisSize: message && message.analysisSize || {
                inputWidth: pixels.width,
                inputHeight: pixels.height,
                depthWidth: extracted.width,
                depthHeight: extracted.height,
                analysisMaxDimension: Math.max(pixels.width, pixels.height)
            }
        },
        timings: {
            totalMs: Math.round(finishedAt - startedAt),
            deepHeightmapProposalMs: Math.round(finishedAt - startedAt)
        },
        warnings
    };
}

function isFeatureFallbackCandidateAllowed(area, context) {
    if (!area || !Array.isArray(area.points) || area.points.length < 3) return false;
    const bounds = polygonBounds(area.points);
    const normalizedArea = boundsArea(bounds);
    if (normalizedArea <= 0.00004 || normalizedArea > 0.12) return false;
    const width = Math.max(0.0001, bounds.maxX - bounds.minX);
    const height = Math.max(0.0001, bounds.maxY - bounds.minY);
    const aspect = Math.max(width / height, height / width);
    const source = String(area.source || '');
    const boxLike = area.points.length <= 4 || source.indexOf('detector-feature') === 0;
    if (boxLike && (normalizedArea > 0.028 || aspect > 4.8)) return false;
    if (aspect > 7.2) return false;
    const stats = sampleFeatureStatsForBounds(bounds, context && context.imageFeatures, context && context.width, context && context.height);
    const featureSignal = Math.max(stats.meanRoof, stats.meanStructure);
    const featureLabel = normalizeDetectorLabel(area && area.featureLabel);
    if (!isRoadTolerantFeature(featureLabel) && stats.meanRoad > 0.68 && featureSignal < 0.42) return false;
    if (!isRoadTolerantFeature(featureLabel) && stats.meanPerspectiveGround > 0.58 && stats.meanPerspective < 0.34 && featureSignal < 0.48) return false;
    if (featureSignal < 0.14 && toNumber(area && area.confidence, 0) < 0.48) return false;
    return true;
}

function buildFeatureFallbackAreas(areas, context) {
    return (Array.isArray(areas) ? areas : []).map((area) => {
        const altitudeM = Math.round(toNumber(area && area.altitudeM, 0) * 10) / 10;
        const featureLabel = area && area.featureLabel || (area && area.source === 'map-roof-semantic' ? 'roof' : 'feature');
        const featureTitle = titleCaseFeatureLabel(featureLabel);
        return Object.assign({}, area, {
            points: simplifyClosedPolygon(Array.isArray(area && area.points) ? area.points : [], getSamRoofPointLimit(polygonArea(area && area.points))),
            altitudeM,
            label: 'AI ' + featureTitle + ' Fallback ' + formatSignedMeters(altitudeM),
            confidence: Math.round(Math.min(0.72, clamp(toNumber(area && area.confidence, 0.46), 0, 1) * 0.88) * 100) / 100,
            source: 'detector-feature-fallback',
            featureLabel: normalizeDetectorLabel(featureLabel)
        });
    }).filter((area) => {
        return isFeatureFallbackCandidateAllowed(area, context) && polygonArea(area.points) > 0.00004;
    });
}

function buildHybridBackend(detectorBackend, samBackend, depthBackend) {
    const detector = String(detectorBackend || '').trim();
    const sam = String(samBackend || '').trim();
    const depth = String(depthBackend || '').trim();
    if (!detector && !sam) return depth;
    const depthTail = depth.replace(/^browser-(?:webgpu|wasm)-/, '');
    const detectorTail = detector.replace(/^browser-(?:webgpu|wasm)-/, '');
    const samTail = sam.replace(/^browser-(?:webgpu|wasm)-/, '');
    const samPart = detector ? (samTail || sam) : sam;
    return [detector || detectorTail, samPart, depthTail].filter(Boolean).join('-');
}

function collectSemanticAreas(scores, width, height, options, labelPrefix, source) {
    const total = width * height;
    const sensitivity = sanitizeAiHeightSensitivity(options.sensitivity);
    const maxAreasCap = clamp(Math.round(toNumber(options.maxAreasCap, 24)), 1, 64);
    const maxAreas = clamp(Math.round(toNumber(options.maxAreas, 10)), 1, maxAreasCap);
    const maxPoints = clamp(Math.round(toNumber(options.maxPointsPerArea, 56)), 8, 96);
    const groundHeightM = toNumber(options.groundHeightM, 0);
    const maxHeightM = Math.max(0, toNumber(options.maxHeightM, 12));
    const exclude = options.excludeMask || null;
    const thresholds = quantiles(scores, sensitivity >= 2.2
        ? [0.86, 0.74, 0.62, 0.52, 0.44]
        : [0.88, 0.76, 0.64, 0.54, 0.46]).filter((value, index, list) => {
        return Number.isFinite(value) && value > 0.12 && (index === 0 || Math.abs(value - list[index - 1]) > 0.018);
    });
    const visited = new Uint8Array(total);
    const claimed = new Uint8Array(total);
    const mark = new Uint8Array(total);
    const queue = new Int32Array(total);
    const minPixels = Math.max(8, Math.round(total * clamp(0.00062 - (sensitivity - 1) * 0.00018, 0.00012, 0.00062)));
    const minArea = clamp(0.00015 - (sensitivity - 1) * 0.000035, 0.00004, 0.00015);
    const maxPixelShare = clamp(0.22 + (sensitivity - 1) * 0.03, 0.22, 0.36);
    const areas = [];
    thresholds.forEach((threshold) => {
        if (areas.length >= maxAreas) return;
        visited.fill(0);
        for (let start = 0; start < total && areas.length < maxAreas; start += 1) {
            if (visited[start] || claimed[start] || scores[start] < threshold || exclude && exclude[start] > 0.88) continue;
            let head = 0;
            let tail = 0;
            const pixels = [];
            let sumScore = 0;
            let sumX = 0;
            let sumY = 0;
            let excludedNear = 0;
            queue[tail] = start;
            tail += 1;
            visited[start] = 1;
            while (head < tail) {
                const current = queue[head];
                head += 1;
                if (claimed[current] || scores[current] < threshold) continue;
                if (exclude && exclude[current] > 0.9) {
                    excludedNear += 1;
                    continue;
                }
                pixels.push(current);
                mark[current] = 1;
                sumScore += scores[current];
                const x = current % width;
                const y = Math.floor(current / width);
                sumX += x;
                sumY += y;
                for (let dy = -1; dy <= 1; dy += 1) {
                    for (let dx = -1; dx <= 1; dx += 1) {
                        if (!dx && !dy) continue;
                        const nx = x + dx;
                        const ny = y + dy;
                        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                        const neighbor = ny * width + nx;
                        if (visited[neighbor]) continue;
                        visited[neighbor] = 1;
                        queue[tail] = neighbor;
                        tail += 1;
                    }
                }
            }
            if (pixels.length < minPixels || pixels.length > total * maxPixelShare) {
                pixels.forEach((pixel) => { mark[pixel] = 0; });
                continue;
            }
            const pixelBox = pixelBounds(pixels, width);
            const boxWidth = Math.max(1, pixelBox.maxX - pixelBox.minX + 1);
            const boxHeight = Math.max(1, pixelBox.maxY - pixelBox.minY + 1);
            const normalizedBoxArea = (boxWidth * boxHeight) / total;
            const fillRatio = pixels.length / Math.max(1, boxWidth * boxHeight);
            const aspect = Math.max(boxWidth / boxHeight, boxHeight / boxWidth);
            if (aspect > 8.5 || aspect > 5.8 && fillRatio < 0.34) {
                pixels.forEach((pixel) => { mark[pixel] = 0; });
                continue;
            }
            const useBoxPolygon = source === 'map-roof-semantic' && aspect < 5.4 && fillRatio > 0.48 && normalizedBoxArea < 0.025;
            const polygon = useBoxPolygon
                ? buildBoxPolygonFromPixelBounds(pixelBox, width, height)
                : buildPolygonFromComponent(pixels, mark, width, height, source === 'map-roof-semantic' ? Math.min(maxPoints, 40) : maxPoints);
            const normalizedArea = polygonArea(polygon);
            if (polygon.length < 3 || normalizedArea < minArea || normalizedArea > 0.36) {
                pixels.forEach((pixel) => { mark[pixel] = 0; });
                continue;
            }
            const meanScore = sumScore / pixels.length;
            const compactness = clamp(fillRatio / Math.max(1, Math.sqrt(aspect)), 0, 1);
            const excludePenalty = Math.min(0.16, excludedNear / Math.max(1, pixels.length) * 0.12);
            const altitudeRatio = clamp(0.46 + meanScore * 0.36 + compactness * 0.1, 0.28, 0.92);
            const altitudeM = groundHeightM + Math.round(maxHeightM * altitudeRatio * 2) / 2;
            const sourceBoost = source === 'map-roof-semantic' ? 0.08 : 0;
            const confidence = clamp(0.5 + meanScore * 0.28 + compactness * 0.18 + sourceBoost - Math.max(0, aspect - 3) * 0.018 - excludePenalty, 0.08, 0.95);
            areas.push({
                points: polygon,
                altitudeM: Math.round(altitudeM * 10) / 10,
                label: labelPrefix + ' ' + (altitudeM >= 0 ? '+' : '') + (Math.round(altitudeM * 10) / 10) + ' m',
                confidence: Math.round(confidence * 100) / 100,
                centroid: {
                    x: Math.round((sumX / pixels.length) / width * 10000) / 10000,
                    y: Math.round((sumY / pixels.length) / height * 10000) / 10000
                },
                source,
                score: Math.round(meanScore * 1000) / 1000,
                pixelCount: pixels.length
            });
            pixels.forEach((pixel) => {
                claimed[pixel] = 1;
                mark[pixel] = 0;
            });
        }
    });
    return areas.sort((a, b) => {
        if (b.confidence !== a.confidence) return b.confidence - a.confidence;
        return b.pixelCount - a.pixelCount;
    }).slice(0, maxAreas);
}

function collectAreas(scores, width, height, options) {
    const total = width * height;
    const sensitivity = sanitizeAiHeightSensitivity(options.sensitivity);
    const maxAreasCap = clamp(Math.round(toNumber(options.maxAreasCap, 48)), 1, 128);
    const maxAreas = clamp(Math.round(toNumber(options.maxAreas, 24)), 1, maxAreasCap);
    const maxPoints = clamp(Math.round(toNumber(options.maxPointsPerArea, 128)), 12, 256);
    const groundHeightM = toNumber(options.groundHeightM, 0);
    const maxHeightM = Math.max(0, toNumber(options.maxHeightM, 12));
    const thresholdLevels = Array.isArray(options.thresholdLevels) && options.thresholdLevels.length
        ? options.thresholdLevels
        : sensitivity >= 2.25
        ? [0.93, 0.84, 0.74, 0.64, 0.54, 0.45]
        : [0.92, 0.82, 0.7, 0.58, 0.48];
    const thresholdFloor = clamp(toNumber(options.minThreshold, 0.16), 0, 1);
    const minThresholdDelta = clamp(toNumber(options.minThresholdDelta, 0.018), 0.001, 0.2);
    const thresholds = quantiles(scores, thresholdLevels).filter((value, index, list) => {
        return Number.isFinite(value) && value > thresholdFloor && (index === 0 || Math.abs(value - list[index - 1]) > minThresholdDelta);
    });
    const visited = new Uint8Array(total);
    const claimed = new Uint8Array(total);
    const mark = new Uint8Array(total);
    const queue = new Int32Array(total);
    const minPixels = Math.max(4, Math.round(toNumber(options.minPixels, total * clamp(0.0018 - (sensitivity - 1) * 0.0006, 0.00025, 0.002))));
    const minArea = clamp(toNumber(options.minArea, 0.00045 - (sensitivity - 1) * 0.00012), 0.00003, 0.002);
    const maxArea = clamp(toNumber(options.maxArea, 0.9), 0.02, 0.95);
    const areas = [];
    thresholds.forEach((threshold) => {
        if (areas.length >= maxAreas) return;
        visited.fill(0);
        for (let start = 0; start < total && areas.length < maxAreas; start += 1) {
            if (visited[start] || claimed[start] || scores[start] < threshold) continue;
            let head = 0;
            let tail = 0;
            const pixels = [];
            let sumScore = 0;
            let sumX = 0;
            let sumY = 0;
            queue[tail] = start;
            tail += 1;
            visited[start] = 1;
            while (head < tail) {
                const current = queue[head];
                head += 1;
                if (claimed[current] || scores[current] < threshold) continue;
                pixels.push(current);
                mark[current] = 1;
                sumScore += scores[current];
                const x = current % width;
                const y = Math.floor(current / width);
                sumX += x;
                sumY += y;
                for (let dy = -1; dy <= 1; dy += 1) {
                    for (let dx = -1; dx <= 1; dx += 1) {
                        if (!dx && !dy) continue;
                        const nx = x + dx;
                        const ny = y + dy;
                        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                        const neighbor = ny * width + nx;
                        if (visited[neighbor]) continue;
                        visited[neighbor] = 1;
                        queue[tail] = neighbor;
                        tail += 1;
                    }
                }
            }
            if (pixels.length < minPixels) {
                pixels.forEach((pixel) => { mark[pixel] = 0; });
                continue;
            }
            const polygon = buildPolygonFromComponent(pixels, mark, width, height, maxPoints);
            const area = polygonArea(polygon);
            if (polygon.length >= 3 && area > minArea && area < maxArea) {
                const meanScore = sumScore / pixels.length;
                const thresholdRatio = clamp((threshold - 0.16) / 0.84, 0, 1);
                const altitudeM = groundHeightM + Math.round(maxHeightM * clamp(0.18 + thresholdRatio * 0.72 + meanScore * 0.1, 0, 1) * 2) / 2;
                areas.push({
                    points: polygon,
                    altitudeM: Math.round(altitudeM * 10) / 10,
                    label: 'AI Depth ' + (altitudeM >= 0 ? '+' : '') + (Math.round(altitudeM * 10) / 10) + ' m',
                    confidence: Math.round(clamp(0.5 + meanScore * 0.38 + Math.min(0.1, pixels.length / total), 0.08, 0.96) * 100) / 100,
                    centroid: {
                        x: Math.round((sumX / pixels.length) / width * 10000) / 10000,
                        y: Math.round((sumY / pixels.length) / height * 10000) / 10000
                    },
                    source: 'depth-model',
                    score: Math.round(meanScore * 1000) / 1000,
                    pixelCount: pixels.length
                });
                pixels.forEach((pixel) => { claimed[pixel] = 1; });
            }
            pixels.forEach((pixel) => { mark[pixel] = 0; });
        }
    });
    return areas.sort((a, b) => {
        if (b.confidence !== a.confidence) return b.confidence - a.confidence;
        return b.pixelCount - a.pixelCount;
    }).slice(0, maxAreas);
}

function buildFaithfulLocalDepthField(rawField, width, height, sensitivity) {
    const total = width * height;
    const fine = boxBlurFloat(rawField, width, height, sensitivity >= 2.4 ? 0 : 1);
    const broad = boxBlurFloat(rawField, width, height, Math.max(5, Math.round(Math.min(width, height) / 22)));
    const field = new Float32Array(total);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const index = y * width + x;
            const left = fine[y * width + Math.max(0, x - 1)];
            const right = fine[y * width + Math.min(width - 1, x + 1)];
            const up = fine[Math.max(0, y - 1) * width + x];
            const down = fine[Math.min(height - 1, y + 1) * width + x];
            const gradient = Math.sqrt((right - left) * (right - left) + (down - up) * (down - up));
            const localRise = Math.max(0, fine[index] - broad[index]);
            field[index] = localRise * 1.28 + gradient * 0.96 + fine[index] * 0.12;
        }
    }
    normalizeScores(field);
    return boxBlurFloat(field, width, height, sensitivity >= 2.5 ? 0 : 1);
}

function buildFaithfulStructureGuidedField(rawField, localField, pixels, width, height) {
    if (!pixels || !pixels.data) return localField;
    const imageFeatures = buildImageFeatureFields(pixels, width, height);
    const depthBase = blendScoreFields(localField, rawField, 0.16);
    const withStructure = imageFeatures && imageFeatures.structure
        ? blendScoreFields(depthBase, imageFeatures.structure, 0.18)
        : depthBase;
    const withRoof = imageFeatures && imageFeatures.roof
        ? blendScoreFields(withStructure, imageFeatures.roof, 0.12)
        : withStructure;
    const groundMask = imageFeatures && imageFeatures.road
        ? combineMaskFields(imageFeatures.road, imageFeatures.shadow, 0.16)
        : imageFeatures && imageFeatures.shadow || null;
    return groundMask ? suppressScoreField(withRoof, groundMask, 0.12) : withRoof;
}

function collectFaithfulHysteresisAreas(seedField, growField, width, height, options, source) {
    const total = width * height;
    if (!seedField || !growField || seedField.length < total || growField.length < total) return [];
    const sensitivity = sanitizeAiHeightSensitivity(options && options.sensitivity);
    const maxAreas = clamp(Math.round(toNumber(options && options.maxAreas, 24)), 1, 96);
    const maxPoints = clamp(Math.round(toNumber(options && options.maxPointsPerArea, 80)), 16, 160);
    const groundHeightM = toNumber(options && options.groundHeightM, 0);
    const maxHeightM = Math.max(0, toNumber(options && options.maxHeightM, 12));
    const seedStats = quantiles(seedField, [0.96, 0.9, 0.82, 0.72, 0.62]);
    const growStats = quantiles(growField, [0.8, 0.68, 0.56, 0.44, 0.34, 0.26]);
    const seedFloor = Math.max(toNumber(options && options.seedFloor, 0.18), seedStats[3] || 0.3);
    const minPixels = Math.max(5, Math.round(toNumber(options && options.minPixels, total * clamp(0.00042 - (sensitivity - 1) * 0.00008, 0.0001, 0.00042))));
    const minArea = clamp(toNumber(options && options.minArea, 0.000055), 0.000025, 0.0012);
    const maxArea = clamp(toNumber(options && options.maxArea, 0.24), 0.02, 0.74);
    const maxPixelShare = clamp(toNumber(options && options.maxPixelShare, 0.22), 0.02, 0.6);
    const seedLimit = Math.max(maxAreas * 50, 120);
    const candidates = findFaithfulSeedCandidates(seedField, width, height, seedFloor, seedLimit);
    const claimed = new Uint8Array(total);
    const visited = new Uint8Array(total);
    const mark = new Uint8Array(total);
    const queue = new Int32Array(total);
    const areas = [];
    for (let candidateIndex = 0; candidateIndex < candidates.length && areas.length < maxAreas; candidateIndex += 1) {
        const candidate = candidates[candidateIndex];
        if (claimed[candidate.index]) continue;
        const seedScore = clamp(seedField[candidate.index], 0, 1);
        const growPeak = clamp(growField[candidate.index], 0, 1);
        const thresholds = [
            Math.max(growStats[2] || 0.36, growPeak * 0.58, seedScore * 0.34),
            Math.max(growStats[3] || 0.28, growPeak * 0.48, seedScore * 0.28),
            Math.max(growStats[4] || 0.22, growPeak * 0.38, seedScore * 0.22),
            Math.max(growStats[5] || 0.16, growPeak * 0.3, seedScore * 0.18)
        ];
        let accepted = null;
        for (let attempt = 0; attempt < thresholds.length && !accepted; attempt += 1) {
            const threshold = clamp(thresholds[attempt], 0.025, 1);
            visited.fill(0);
            let head = 0;
            let tail = 0;
            let sumSeed = 0;
            let sumGrow = 0;
            let sumX = 0;
            let sumY = 0;
            const pixels = [];
            queue[tail] = candidate.index;
            tail += 1;
            visited[candidate.index] = 1;
            while (head < tail) {
                const current = queue[head];
                head += 1;
                if (claimed[current] || growField[current] < threshold) continue;
                pixels.push(current);
                mark[current] = 1;
                sumSeed += clamp(seedField[current], 0, 1);
                sumGrow += clamp(growField[current], 0, 1);
                const x = current % width;
                const y = Math.floor(current / width);
                sumX += x;
                sumY += y;
                for (let dy = -1; dy <= 1; dy += 1) {
                    for (let dx = -1; dx <= 1; dx += 1) {
                        if (!dx && !dy) continue;
                        const nx = x + dx;
                        const ny = y + dy;
                        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                        const neighbor = ny * width + nx;
                        if (visited[neighbor]) continue;
                        visited[neighbor] = 1;
                        queue[tail] = neighbor;
                        tail += 1;
                    }
                }
                if (pixels.length > total * maxPixelShare) break;
            }
            if (pixels.length < minPixels || pixels.length > total * maxPixelShare) {
                pixels.forEach((pixel) => { mark[pixel] = 0; });
                continue;
            }
            const polygon = buildPolygonFromComponent(pixels, mark, width, height, maxPoints);
            const normalizedArea = polygonArea(polygon);
            const bounds = polygonBounds(polygon);
            const boxArea = boundsArea(bounds);
            const boxWidth = Math.max(0.0001, bounds.maxX - bounds.minX);
            const boxHeight = Math.max(0.0001, bounds.maxY - bounds.minY);
            const aspect = Math.max(boxWidth / boxHeight, boxHeight / boxWidth);
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            if (polygon.length < 3 || normalizedArea < minArea || normalizedArea > maxArea || boxArea > maxArea * 1.65 || aspect > 7.5) continue;
            const meanSeed = sumSeed / pixels.length;
            const meanGrow = sumGrow / pixels.length;
            const altitudeRatio = clamp(0.18 + Math.max(meanSeed, meanGrow) * 0.68 + seedScore * 0.12, 0, 1);
            const altitudeM = groundHeightM + Math.round(maxHeightM * altitudeRatio * 2) / 2;
            accepted = {
                points: polygon,
                altitudeM: Math.round(altitudeM * 10) / 10,
                label: 'Faithful Depth ' + formatSignedMeters(altitudeM),
                confidence: Math.round(clamp(0.42 + seedScore * 0.24 + meanGrow * 0.2 + Math.min(0.1, pixels.length / total), 0.08, 0.9) * 100) / 100,
                centroid: {
                    x: Math.round((sumX / pixels.length) / width * 10000) / 10000,
                    y: Math.round((sumY / pixels.length) / height * 10000) / 10000
                },
                source,
                score: Math.round(Math.max(meanSeed, meanGrow) * 1000) / 1000,
                pixelCount: pixels.length
            };
            pixels.forEach((pixel) => { claimed[pixel] = 1; });
        }
        if (accepted) areas.push(accepted);
    }
    return areas;
}

function isFaithfulDepthAreaAllowed(area, totalPixels) {
    if (!area || !Array.isArray(area.points) || area.points.length < 3) return false;
    const normalizedArea = polygonArea(area.points);
    if (normalizedArea < 0.00008 || normalizedArea > 0.68) return false;
    const bounds = polygonBounds(area.points);
    const boxArea = boundsArea(bounds);
    if (boxArea < 0.00008 || boxArea > 0.72) return false;
    const width = Math.max(0.0001, bounds.maxX - bounds.minX);
    const height = Math.max(0.0001, bounds.maxY - bounds.minY);
    const aspect = Math.max(width / height, height / width);
    if (aspect > 10) return false;
    const pixelCount = Math.max(0, Math.round(toNumber(area && area.pixelCount, 0)));
    if (totalPixels > 0 && pixelCount > totalPixels * 0.7) return false;
    return true;
}

function buildFaithfulFilledComponentArea(area, fillField, context, thresholdScale) {
    const width = Math.max(1, Math.round(toNumber(context && context.width, 1)));
    const height = Math.max(1, Math.round(toNumber(context && context.height, 1)));
    const total = width * height;
    if (!fillField || fillField.length < total || !area || !Array.isArray(area.points) || area.points.length < 3) return null;
    const originalArea = Math.max(0.000001, polygonArea(area.points));
    const originalBounds = polygonBounds(area.points);
    const originalBoxArea = boundsArea(originalBounds);
    const pad = clamp(Math.sqrt(originalBoxArea) * 0.07, 0.003, 0.022);
    const bounds = expandNormalizedBounds(originalBounds, pad);
    const minX = clamp(Math.floor(bounds.minX * width), 0, width - 1);
    const minY = clamp(Math.floor(bounds.minY * height), 0, height - 1);
    const maxX = clamp(Math.ceil(bounds.maxX * width), minX + 1, width);
    const maxY = clamp(Math.ceil(bounds.maxY * height), minY + 1, height);
    const values = [];
    let peakValue = 0;
    let peakIndex = -1;
    for (let y = minY; y < maxY; y += 1) {
        for (let x = minX; x < maxX; x += 1) {
            const index = y * width + x;
            const value = clamp(fillField[index], 0, 1);
            values.push(value);
            if (value > peakValue) {
                peakValue = value;
                peakIndex = index;
            }
        }
    }
    if (!values.length || peakIndex < 0 || peakValue < 0.08) return null;
    values.sort((a, b) => a - b);
    const q = (level) => values[clamp(Math.round((values.length - 1) * clamp(level, 0, 1)), 0, values.length - 1)] || 0;
    const center = area && area.centroid || centroidFromPoints(area.points);
    const centerX = clamp(Math.floor(clamp(toNumber(center && center.x, 0.5), 0, 1) * width), minX, maxX - 1);
    const centerY = clamp(Math.floor(clamp(toNumber(center && center.y, 0.5), 0, 1) * height), minY, maxY - 1);
    const centerIndex = centerY * width + centerX;
    const thresholds = [
        Math.max(q(0.56), peakValue * clamp(toNumber(thresholdScale, 0.52), 0.32, 0.78)),
        Math.max(q(0.46), peakValue * clamp(toNumber(thresholdScale, 0.52) - 0.09, 0.28, 0.7)),
        Math.max(q(0.36), peakValue * clamp(toNumber(thresholdScale, 0.52) - 0.16, 0.24, 0.62))
    ];
    const visited = new Uint8Array(total);
    const mark = new Uint8Array(total);
    const queue = new Int32Array(Math.max(1, total));
    const maxPoints = clamp(Math.round(toNumber(context && context.maxPointsPerArea, 80)), 16, 160);
    for (let attempt = 0; attempt < thresholds.length; attempt += 1) {
        const threshold = clamp(thresholds[attempt], 0.02, 1);
        visited.fill(0);
        const startIndex = fillField[centerIndex] >= threshold ? centerIndex : peakIndex;
        let head = 0;
        let tail = 0;
        let sumScore = 0;
        let sumX = 0;
        let sumY = 0;
        const pixels = [];
        queue[tail] = startIndex;
        tail += 1;
        visited[startIndex] = 1;
        while (head < tail) {
            const current = queue[head];
            head += 1;
            const x = current % width;
            const y = Math.floor(current / width);
            if (x < minX || y < minY || x >= maxX || y >= maxY) continue;
            if (fillField[current] < threshold) continue;
            pixels.push(current);
            mark[current] = 1;
            sumScore += clamp(fillField[current], 0, 1);
            sumX += x;
            sumY += y;
            for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                    if (!dx && !dy) continue;
                    const nx = x + dx;
                    const ny = y + dy;
                    if (nx < minX || ny < minY || nx >= maxX || ny >= maxY) continue;
                    const neighbor = ny * width + nx;
                    if (visited[neighbor]) continue;
                    visited[neighbor] = 1;
                    queue[tail] = neighbor;
                    tail += 1;
                }
            }
        }
        if (pixels.length < 5) {
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            continue;
        }
        const polygon = buildPolygonFromComponent(pixels, mark, width, height, maxPoints);
        const filledArea = polygonArea(polygon);
        const fillBounds = polygonBounds(polygon);
        const fillBoxArea = boundsArea(fillBounds);
        const fillWidth = Math.max(0.0001, fillBounds.maxX - fillBounds.minX);
        const fillHeight = Math.max(0.0001, fillBounds.maxY - fillBounds.minY);
        const aspect = Math.max(fillWidth / fillHeight, fillHeight / fillWidth);
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        if (polygon.length < 3 || filledArea <= originalArea * 1.08 || filledArea > originalBoxArea * 2.4 || fillBoxArea > 0.16 || aspect > 6.2) continue;
        const meanScore = sumScore / pixels.length;
        return Object.assign({}, area, {
            points: polygon,
            source: String(area && area.source || 'depth') + '-filled',
            confidence: Math.round(clamp(toNumber(area && area.confidence, 0.5) - 0.02 + meanScore * 0.04, 0.08, 0.96) * 100) / 100,
            centroid: {
                x: Math.round((sumX / pixels.length) / width * 10000) / 10000,
                y: Math.round((sumY / pixels.length) / height * 10000) / 10000
            },
            score: Math.round(meanScore * 1000) / 1000,
            pixelCount: pixels.length
        });
    }
    return null;
}

function collectSortedFieldValuesInPixelBounds(field, width, height, minX, minY, maxX, maxY, borderOnly) {
    const values = [];
    if (!field || !field.length || width <= 0 || height <= 0) return values;
    for (let y = minY; y < maxY; y += 1) {
        for (let x = minX; x < maxX; x += 1) {
            if (borderOnly && x !== minX && y !== minY && x !== maxX - 1 && y !== maxY - 1) continue;
            values.push(clamp(field[y * width + x], 0, 1));
        }
    }
    values.sort((a, b) => a - b);
    return values;
}

function sortedQuantile(values, level) {
    if (!Array.isArray(values) || !values.length) return 0;
    const index = clamp(Math.round((values.length - 1) * clamp(level, 0, 1)), 0, values.length - 1);
    return values[index] || 0;
}

function isNormalizedPointInsidePolygon(point, polygon) {
    if (!point || !Array.isArray(polygon) || polygon.length < 3) return false;
    const px = clamp(point.x, 0, 1);
    const py = clamp(point.y, 0, 1);
    let inside = false;
    for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
        const current = polygon[index] || {};
        const last = polygon[previous] || {};
        const x1 = clamp(current.x, 0, 1);
        const y1 = clamp(current.y, 0, 1);
        const x2 = clamp(last.x, 0, 1);
        const y2 = clamp(last.y, 0, 1);
        const dy = y2 - y1;
        const denominator = Math.abs(dy) < 0.0000001 ? (dy < 0 ? -0.0000001 : 0.0000001) : dy;
        const intersects = (y1 > py) !== (y2 > py) && px < ((x2 - x1) * (py - y1)) / denominator + x1;
        if (intersects) inside = !inside;
    }
    return inside;
}

function buildFaithfulRoofCompletionPixels(basePixels, acceptsPixel, context) {
    const width = Math.max(1, Math.round(toNumber(context && context.width, 1)));
    const height = Math.max(1, Math.round(toNumber(context && context.height, 1)));
    const total = width * height;
    const minX = Math.max(0, Math.round(toNumber(context && context.minX, 0)));
    const minY = Math.max(0, Math.round(toNumber(context && context.minY, 0)));
    const maxX = clamp(Math.round(toNumber(context && context.maxX, width)), minX + 1, width);
    const maxY = clamp(Math.round(toNumber(context && context.maxY, height)), minY + 1, height);
    const originalBounds = context && context.originalBounds;
    const originalPolygon = Array.isArray(context && context.originalPolygon) ? context.originalPolygon : [];
    const maxPixels = Math.max(8, Math.round(toNumber(context && context.maxPixels, total * 0.18)));
    const accepted = new Uint8Array(total);
    const kept = new Uint8Array(total);
    const componentVisited = new Uint8Array(total);
    const queue = new Int32Array(total);
    const baseSet = new Uint8Array(total);
    (Array.isArray(basePixels) ? basePixels : []).forEach((pixel) => {
        if (pixel >= 0 && pixel < total) baseSet[pixel] = 1;
    });

    for (let y = minY; y < maxY; y += 1) {
        for (let x = minX; x < maxX; x += 1) {
            const index = y * width + x;
            if (acceptsPixel(index)) accepted[index] = 1;
        }
    }

    const retained = [];
    for (let start = minY * width + minX; start < total; start += 1) {
        const startY = Math.floor(start / width);
        if (startY < minY || startY >= maxY) continue;
        const startX = start % width;
        if (startX < minX || startX >= maxX || componentVisited[start] || !accepted[start]) continue;
        let head = 0;
        let tail = 0;
        let overlapOriginal = 0;
        let overlapBase = 0;
        let sumX = 0;
        let sumY = 0;
        const pixels = [];
        queue[tail] = start;
        tail += 1;
        componentVisited[start] = 1;
        while (head < tail) {
            const current = queue[head];
            head += 1;
            if (!accepted[current]) continue;
            pixels.push(current);
            const x = current % width;
            const y = Math.floor(current / width);
            sumX += x;
            sumY += y;
            if (baseSet[current]) overlapBase += 1;
            if (isNormalizedPointInsidePolygon({ x: (x + 0.5) / width, y: (y + 0.5) / height }, originalPolygon)) overlapOriginal += 1;
            for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                    if (!dx && !dy) continue;
                    const nx = x + dx;
                    const ny = y + dy;
                    if (nx < minX || ny < minY || nx >= maxX || ny >= maxY) continue;
                    const neighbor = ny * width + nx;
                    if (componentVisited[neighbor]) continue;
                    componentVisited[neighbor] = 1;
                    queue[tail] = neighbor;
                    tail += 1;
                }
            }
        }
        if (!pixels.length) continue;
        const centroid = {
            x: (sumX / pixels.length + 0.5) / width,
            y: (sumY / pixels.length + 0.5) / height
        };
        const centroidInsideExpanded = isPointInsideBounds(centroid, expandNormalizedBounds(originalBounds, 0.035));
        const keep = overlapBase > 0 ||
            overlapOriginal / pixels.length > 0.08 ||
            (centroidInsideExpanded && pixels.length >= 4);
        if (!keep) continue;
        retained.push.apply(retained, pixels);
        pixels.forEach((pixel) => { kept[pixel] = 1; });
        if (retained.length > maxPixels) break;
    }

    if (retained.length <= basePixels.length || retained.length > maxPixels) return basePixels;
    for (let pass = 0; pass < 2; pass += 1) {
        const additions = [];
        for (let y = minY + 1; y < maxY - 1; y += 1) {
            for (let x = minX + 1; x < maxX - 1; x += 1) {
                const index = y * width + x;
                if (kept[index] || !accepted[index]) continue;
                let neighbors = 0;
                for (let dy = -1; dy <= 1; dy += 1) {
                    for (let dx = -1; dx <= 1; dx += 1) {
                        if (!dx && !dy) continue;
                        if (kept[(y + dy) * width + x + dx]) neighbors += 1;
                    }
                }
                const horizontalBridge = kept[y * width + x - 1] && kept[y * width + x + 1];
                const verticalBridge = kept[(y - 1) * width + x] && kept[(y + 1) * width + x];
                if (neighbors >= 3 || horizontalBridge || verticalBridge) additions.push(index);
            }
        }
        additions.forEach((pixel) => {
            if (!kept[pixel]) {
                kept[pixel] = 1;
                retained.push(pixel);
            }
        });
        if (!additions.length || retained.length > maxPixels) break;
    }
    return retained.length > maxPixels ? basePixels : retained;
}

function buildPolygonFromFaithfulPixels(pixels, mark, width, height, maxPoints, preferOuterWrap) {
    const polygon = buildPolygonFromComponent(pixels, mark, width, height, maxPoints);
    if (!preferOuterWrap || !Array.isArray(pixels) || pixels.length < 8) return polygon;
    const pixelBox = pixelBounds(pixels, width);
    const boxArea = Math.max(0.000001, ((pixelBox.maxX - pixelBox.minX + 1) / width) * ((pixelBox.maxY - pixelBox.minY + 1) / height));
    const polygonSize = polygonArea(polygon);
    if (polygonSize >= boxArea * 0.46) return polygon;
    const boundary = [];
    pixels.forEach((pixel) => {
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        const isBoundary =
            x === 0 || y === 0 || x === width - 1 || y === height - 1 ||
            !mark[pixel - 1] ||
            !mark[pixel + 1] ||
            !mark[pixel - width] ||
            !mark[pixel + width];
        if (isBoundary) {
            boundary.push({
                x: clamp((x + 0.5) / width, 0, 1),
                y: clamp((y + 0.5) / height, 0, 1)
            });
        }
    });
    const wrapped = buildRadialPolygon(boundary, maxPoints);
    const wrappedArea = polygonArea(wrapped);
    return wrapped.length >= 3 && wrappedArea >= polygonSize && wrappedArea <= boxArea * 1.18 ? wrapped : polygon;
}

function getFaithfulAreaShapeMetrics(area) {
    const points = Array.isArray(area && area.points) ? area.points : [];
    const areaSize = Math.max(0.000001, polygonArea(points));
    const bounds = polygonBounds(points);
    const boxArea = Math.max(0.000001, boundsArea(bounds));
    const width = Math.max(0.0001, bounds.maxX - bounds.minX);
    const height = Math.max(0.0001, bounds.maxY - bounds.minY);
    return {
        areaSize,
        bounds,
        boxArea,
        aspect: Math.max(width / height, height / width),
        boxToPolygon: boxArea / areaSize
    };
}

function approximatePolygonOverlapStats(a, b) {
    const aPoints = Array.isArray(a && a.points) ? a.points : [];
    const bPoints = Array.isArray(b && b.points) ? b.points : [];
    if (aPoints.length < 3 || bPoints.length < 3) return { smaller: 0, iou: 0 };
    const aBounds = polygonBounds(aPoints);
    const bBounds = polygonBounds(bPoints);
    const minX = Math.max(aBounds.minX, bBounds.minX);
    const minY = Math.max(aBounds.minY, bBounds.minY);
    const maxX = Math.min(aBounds.maxX, bBounds.maxX);
    const maxY = Math.min(aBounds.maxY, bBounds.maxY);
    if (maxX <= minX || maxY <= minY) return { smaller: 0, iou: 0 };
    const width = maxX - minX;
    const height = maxY - minY;
    const stepsX = clamp(Math.ceil(width * 160), 6, 28);
    const stepsY = clamp(Math.ceil(height * 160), 6, 28);
    let insideA = 0;
    let insideB = 0;
    let both = 0;
    for (let y = 0; y < stepsY; y += 1) {
        const py = minY + (y + 0.5) / stepsY * height;
        for (let x = 0; x < stepsX; x += 1) {
            const px = minX + (x + 0.5) / stepsX * width;
            const point = { x: px, y: py };
            const inA = isNormalizedPointInsidePolygon(point, aPoints);
            const inB = isNormalizedPointInsidePolygon(point, bPoints);
            if (inA) insideA += 1;
            if (inB) insideB += 1;
            if (inA && inB) both += 1;
        }
    }
    const smaller = both / Math.max(1, Math.min(insideA, insideB));
    const union = insideA + insideB - both;
    return {
        smaller,
        iou: union > 0 ? both / union : 0
    };
}

function scoreFaithfulDepthAreaForMerge(area) {
    const metrics = getFaithfulAreaShapeMetrics(area);
    const source = String(area && area.source || '');
    const roofOrRaw = source.indexOf('roof') !== -1 || source.indexOf('raw') !== -1 || source.indexOf('hysteresis') !== -1;
    const detailPenalty = source.indexOf('detail') !== -1 || source.indexOf('subtle') !== -1 ? 0.02 : 0;
    const edgePenalty = Math.max(0, metrics.aspect - 4.4) * 0.018 + Math.max(0, metrics.boxToPolygon - 2.3) * 0.035;
    const areaBonus = Math.min(0.16, Math.sqrt(metrics.areaSize) * 0.42);
    return clamp(toNumber(area && area.confidence, 0.5) + areaBonus + (roofOrRaw ? 0.025 : 0) - detailPenalty - edgePenalty, 0, 1.2);
}

function mergeFaithfulDepthAreas(areas, maxAreas) {
    const limit = Math.max(1, Math.round(toNumber(maxAreas, 24)));
    const ordered = (Array.isArray(areas) ? areas : []).filter((area) => {
        return area && Array.isArray(area.points) && area.points.length >= 3;
    }).sort((a, b) => {
        const scoreDelta = scoreFaithfulDepthAreaForMerge(b) - scoreFaithfulDepthAreaForMerge(a);
        if (Math.abs(scoreDelta) > 0.0001) return scoreDelta;
        return toNumber(b && b.pixelCount, 0) - toNumber(a && a.pixelCount, 0);
    });
    const merged = [];
    ordered.forEach((candidate) => {
        const candidateMetrics = getFaithfulAreaShapeMetrics(candidate);
        const candidateScore = scoreFaithfulDepthAreaForMerge(candidate);
        for (let index = 0; index < merged.length; index += 1) {
            const existing = merged[index];
            const existingMetrics = getFaithfulAreaShapeMetrics(existing);
            const boundsOverlap = boundsOverlapRatio(candidateMetrics.bounds, existingMetrics.bounds);
            if (boundsOverlap < 0.34) continue;
            const overlap = approximatePolygonOverlapStats(candidate, existing);
            const sameZone = overlap.smaller > 0.66 || overlap.iou > 0.42 || boundsOverlap > 0.82 && areaCentroidDistance(candidate, existing) < 0.035;
            if (!sameZone) continue;
            const existingScore = scoreFaithfulDepthAreaForMerge(existing);
            const candidateIsFuller = candidateMetrics.areaSize > existingMetrics.areaSize * 1.18 && candidateMetrics.boxToPolygon <= existingMetrics.boxToPolygon + 0.8;
            if (candidateScore > existingScore + 0.025 || candidateIsFuller && candidateScore > existingScore - 0.045) {
                merged[index] = candidate;
            }
            return;
        }
        merged.push(candidate);
    });
    return merged.sort((a, b) => {
        const scoreDelta = scoreFaithfulDepthAreaForMerge(b) - scoreFaithfulDepthAreaForMerge(a);
        if (Math.abs(scoreDelta) > 0.0001) return scoreDelta;
        return toNumber(b && b.pixelCount, 0) - toNumber(a && a.pixelCount, 0);
    }).slice(0, limit);
}

function buildFaithfulRawDepthAlignedArea(area, context, totalPixels) {
    const width = Math.max(1, Math.round(toNumber(context && context.width, 1)));
    const height = Math.max(1, Math.round(toNumber(context && context.height, 1)));
    const total = width * height;
    const rawField = context && context.rawField;
    if (width < 3 || height < 3 || !rawField || rawField.length < total || !area || !Array.isArray(area.points) || area.points.length < 3) return null;
    const supportField = context && (context.roofContrastField || context.contourField || context.detailField);
    const originalArea = Math.max(0.000001, polygonArea(area.points));
    const originalBounds = polygonBounds(area.points);
    const originalBoxArea = Math.max(0.000001, boundsArea(originalBounds));
    const originalWidth = Math.max(0.0001, originalBounds.maxX - originalBounds.minX);
    const originalHeight = Math.max(0.0001, originalBounds.maxY - originalBounds.minY);
    const originalAspect = Math.max(originalWidth / originalHeight, originalHeight / originalWidth);
    const originalBoxToPolygon = originalBoxArea / originalArea;
    const source = String(area && area.source || '');
    const roofSource = source.indexOf('ridge') !== -1 ||
        source.indexOf('roof') !== -1 ||
        source.indexOf('hysteresis') !== -1;
    const strictSource = source.indexOf('detail') !== -1 ||
        source.indexOf('subtle') !== -1 ||
        source.indexOf('filled') !== -1;
    const edgeLikeSource = source.indexOf('ridge') !== -1 ||
        source.indexOf('contour') !== -1 ||
        source.indexOf('detail') !== -1 ||
        source.indexOf('raw-local') !== -1;
    const edgeLike = edgeLikeSource && (originalAspect > 4.8 || originalBoxToPolygon > 2.4 || Math.min(originalWidth, originalHeight) < 0.012 && Math.max(originalWidth, originalHeight) > 0.028);
    const pad = edgeLike
        ? clamp(Math.max(Math.sqrt(originalBoxArea) * 0.72, Math.max(originalWidth, originalHeight) * 0.62, Math.min(originalWidth, originalHeight) * 4.2), 0.018, 0.092)
        : clamp(Math.sqrt(originalBoxArea) * 0.12, 0.004, 0.038);
    const bounds = expandNormalizedBounds(originalBounds, pad);
    const minX = clamp(Math.floor(bounds.minX * width), 0, width - 2);
    const minY = clamp(Math.floor(bounds.minY * height), 0, height - 2);
    const maxX = clamp(Math.ceil(bounds.maxX * width), minX + 2, width);
    const maxY = clamp(Math.ceil(bounds.maxY * height), minY + 2, height);
    if ((maxX - minX) * (maxY - minY) < 12) return null;
    const rawValues = collectSortedFieldValuesInPixelBounds(rawField, width, height, minX, minY, maxX, maxY, false);
    const rawBorder = collectSortedFieldValuesInPixelBounds(rawField, width, height, minX, minY, maxX, maxY, true);
    if (!rawValues.length || rawBorder.length < 4) return null;
    const rawBorderMid = sortedQuantile(rawBorder, 0.5);
    const rawBorderSpread = Math.max(sortedQuantile(rawBorder, 0.78) - sortedQuantile(rawBorder, 0.22), 0.01);
    const windowSpread = Math.max(sortedQuantile(rawValues, 0.84) - sortedQuantile(rawValues, 0.16), rawBorderSpread, 0.018);
    let supportFloor = 0;
    if (supportField && supportField.length >= total) {
        const supportBorder = collectSortedFieldValuesInPixelBounds(supportField, width, height, minX, minY, maxX, maxY, true);
        supportFloor = Math.max(sortedQuantile(supportBorder, 0.74), 0.08);
    }

    const originalMinX = edgeLike ? minX : clamp(Math.floor(originalBounds.minX * width), minX, maxX - 1);
    const originalMinY = edgeLike ? minY : clamp(Math.floor(originalBounds.minY * height), minY, maxY - 1);
    const originalMaxX = edgeLike ? maxX : clamp(Math.ceil(originalBounds.maxX * width), originalMinX + 1, maxX);
    const originalMaxY = edgeLike ? maxY : clamp(Math.ceil(originalBounds.maxY * height), originalMinY + 1, maxY);
    const interiorDeltas = [];
    let seedIndex = -1;
    let seedScore = -1;
    let interiorCount = 0;
    let visibleCount = 0;
    let sumDelta = 0;
    const baseVisibleFloor = clamp(Math.max(0.018, rawBorderSpread * 0.68, windowSpread * 0.18), 0.014, 0.075);
    const visibleFloor = roofSource ? clamp(baseVisibleFloor * 0.82, 0.011, 0.064) : baseVisibleFloor;
    for (let y = originalMinY; y < originalMaxY; y += 1) {
        for (let x = originalMinX; x < originalMaxX; x += 1) {
            const point = { x: (x + 0.5) / width, y: (y + 0.5) / height };
            if (!edgeLike && !isNormalizedPointInsidePolygon(point, area.points)) continue;
            const index = y * width + x;
            const delta = Math.abs(clamp(rawField[index], 0, 1) - rawBorderMid);
            const support = supportField && supportField.length > index ? clamp(supportField[index], 0, 1) : 0;
            const score = delta * 0.78 + support * 0.22;
            interiorDeltas.push(delta);
            interiorCount += 1;
            sumDelta += delta;
            if (delta >= visibleFloor) visibleCount += 1;
            if (score > seedScore) {
                seedScore = score;
                seedIndex = index;
            }
        }
    }
    if (interiorCount < 4 || seedIndex < 0) return null;
    interiorDeltas.sort((a, b) => a - b);
    const meanDelta = sumDelta / interiorCount;
    const strongDelta = sortedQuantile(interiorDeltas, 0.72);
    const visibleShare = visibleCount / interiorCount;
    const minVisibleShare = edgeLike ? 0.035 : roofSource ? 0.075 : strictSource ? 0.18 : 0.1;
    if (meanDelta < visibleFloor * 0.52 && strongDelta < visibleFloor * 0.86) return null;
    if (visibleShare < minVisibleShare && strongDelta < visibleFloor * 1.12) return null;

    const scratch = context && context.rawAlignScratch || {};
    const visited = scratch.visited && scratch.visited.length >= total ? scratch.visited : new Uint8Array(total);
    const mark = scratch.mark && scratch.mark.length >= total ? scratch.mark : new Uint8Array(total);
    const queue = scratch.queue && scratch.queue.length >= total ? scratch.queue : new Int32Array(total);
    const maxPoints = clamp(Math.round(toNumber(context && context.maxPointsPerArea, 80)), 16, 160);
    const maxPixels = Math.max(8, Math.round(toNumber(totalPixels, total) * 0.2));
    const thresholds = [
        clamp(Math.max(visibleFloor, sortedQuantile(interiorDeltas, 0.46)), 0.014, 0.14),
        clamp(Math.max(visibleFloor * 0.9, sortedQuantile(interiorDeltas, 0.34)), 0.012, 0.12),
        clamp(Math.max(visibleFloor * 0.78, sortedQuantile(interiorDeltas, 0.24)), 0.011, 0.1)
    ];
    if (roofSource) {
        thresholds.push(clamp(Math.max(visibleFloor * 0.58, sortedQuantile(interiorDeltas, 0.16)), 0.009, 0.082));
    }

    function acceptsRawPixel(index, threshold) {
        const x = index % width;
        const y = Math.floor(index / width);
        if (x < minX || y < minY || x >= maxX || y >= maxY) return false;
        const delta = Math.abs(clamp(rawField[index], 0, 1) - rawBorderMid);
        if (delta >= threshold) return true;
        const support = supportField && supportField.length > index ? clamp(supportField[index], 0, 1) : 0;
        if (roofSource && delta >= threshold * 0.58 && support >= supportFloor * 0.86) return true;
        return delta >= threshold * 0.82 && support >= supportFloor * 0.92;
    }

    for (let attempt = 0; attempt < thresholds.length; attempt += 1) {
        const threshold = thresholds[attempt];
        visited.fill(0);
        let startIndex = seedIndex;
        if (!acceptsRawPixel(startIndex, threshold)) {
            let bestAcceptedScore = -1;
            for (let y = originalMinY; y < originalMaxY; y += 1) {
                for (let x = originalMinX; x < originalMaxX; x += 1) {
                    const point = { x: (x + 0.5) / width, y: (y + 0.5) / height };
                    if (!edgeLike && !isNormalizedPointInsidePolygon(point, area.points)) continue;
                    const index = y * width + x;
                    if (!acceptsRawPixel(index, threshold)) continue;
                    const score = Math.abs(clamp(rawField[index], 0, 1) - rawBorderMid);
                    if (score > bestAcceptedScore) {
                        bestAcceptedScore = score;
                        startIndex = index;
                    }
                }
            }
            if (bestAcceptedScore < 0) continue;
        }

        let head = 0;
        let tail = 0;
        let sumRawDelta = 0;
        let sumX = 0;
        let sumY = 0;
        const pixels = [];
        queue[tail] = startIndex;
        tail += 1;
        visited[startIndex] = 1;
        while (head < tail) {
            const current = queue[head];
            head += 1;
            if (!acceptsRawPixel(current, threshold)) continue;
            pixels.push(current);
            mark[current] = 1;
            const x = current % width;
            const y = Math.floor(current / width);
            sumX += x;
            sumY += y;
            sumRawDelta += Math.abs(clamp(rawField[current], 0, 1) - rawBorderMid);
            if (pixels.length > maxPixels) break;
            for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                    if (!dx && !dy) continue;
                    const nx = x + dx;
                    const ny = y + dy;
                    if (nx < minX || ny < minY || nx >= maxX || ny >= maxY) continue;
                    const neighbor = ny * width + nx;
                    if (visited[neighbor]) continue;
                    visited[neighbor] = 1;
                    queue[tail] = neighbor;
                    tail += 1;
                }
            }
        }
        if (pixels.length < 5 || pixels.length > maxPixels) {
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            continue;
        }
        let finalPixels = pixels;
        if (roofSource || edgeLike) {
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            finalPixels = buildFaithfulRoofCompletionPixels(pixels, (index) => {
                return acceptsRawPixel(index, threshold * (edgeLike ? 0.82 : 0.9));
            }, {
                width,
                height,
                minX,
                minY,
                maxX,
                maxY,
                maxPixels,
                originalBounds,
                originalPolygon: area.points
            });
            finalPixels.forEach((pixel) => { mark[pixel] = 1; });
            sumRawDelta = 0;
            sumX = 0;
            sumY = 0;
            finalPixels.forEach((pixel) => {
                const x = pixel % width;
                const y = Math.floor(pixel / width);
                sumX += x;
                sumY += y;
                sumRawDelta += Math.abs(clamp(rawField[pixel], 0, 1) - rawBorderMid);
            });
        }
        const polygon = buildPolygonFromFaithfulPixels(finalPixels, mark, width, height, maxPoints, roofSource || edgeLike);
        const alignedArea = polygonArea(polygon);
        const alignedBounds = polygonBounds(polygon);
        const alignedBoxArea = boundsArea(alignedBounds);
        const alignedWidth = Math.max(0.0001, alignedBounds.maxX - alignedBounds.minX);
        const alignedHeight = Math.max(0.0001, alignedBounds.maxY - alignedBounds.minY);
        const alignedAspect = Math.max(alignedWidth / alignedHeight, alignedHeight / alignedWidth);
        const overlap = boundsOverlapRatio(originalBounds, alignedBounds);
        finalPixels.forEach((pixel) => { mark[pixel] = 0; });
        if (polygon.length < 3 || alignedArea < 0.000035) continue;
        if (alignedBoxArea > Math.max(0.022, originalBoxArea * 4.2) || alignedBoxArea > 0.24) continue;
        if (alignedAspect > 8.4 || overlap < 0.34) continue;
        if (originalArea > 0.00042 && alignedArea < originalArea * (roofSource ? 0.22 : strictSource ? 0.42 : 0.34)) continue;
        const alignedMeanDelta = sumRawDelta / finalPixels.length;
        if (alignedMeanDelta < threshold * 0.68) continue;
        return Object.assign({}, area, {
            points: polygon,
            source: source + '-raw-aligned',
            confidence: Math.round(clamp(toNumber(area && area.confidence, 0.5) + alignedMeanDelta * 0.08 - attempt * 0.02, 0.08, 0.96) * 100) / 100,
            centroid: {
                x: Math.round((sumX / finalPixels.length) / width * 10000) / 10000,
                y: Math.round((sumY / finalPixels.length) / height * 10000) / 10000
            },
            score: Math.round(Math.max(toNumber(area && area.score, 0), alignedMeanDelta) * 1000) / 1000,
            pixelCount: finalPixels.length,
            rawDepthSupport: {
                meanDelta: Math.round(meanDelta * 1000) / 1000,
                strongDelta: Math.round(strongDelta * 1000) / 1000,
                visibleShare: Math.round(visibleShare * 1000) / 1000
            }
        });
    }
    return null;
}

function buildFaithfulRoofContrastArea(area, context) {
    const width = Math.max(1, Math.round(toNumber(context && context.width, 1)));
    const height = Math.max(1, Math.round(toNumber(context && context.height, 1)));
    const total = width * height;
    const rawField = context && context.rawField;
    const contourField = context && context.contourField;
    const detailField = context && context.detailField;
    const ridgeField = context && context.ridgeField;
    if (width < 3 || height < 3) return null;
    if (!rawField || rawField.length < total || !area || !Array.isArray(area.points) || area.points.length < 3) return null;
    const originalArea = Math.max(0.000001, polygonArea(area.points));
    const originalBounds = polygonBounds(area.points);
    const originalBoxArea = Math.max(0.000001, boundsArea(originalBounds));
    const originalWidth = Math.max(0.0001, originalBounds.maxX - originalBounds.minX);
    const originalHeight = Math.max(0.0001, originalBounds.maxY - originalBounds.minY);
    const originalAspect = Math.max(originalWidth / originalHeight, originalHeight / originalWidth);
    if (originalBoxArea < 0.00008 || originalBoxArea > 0.12 || originalAspect > 7.2) return null;
    const source = String(area && area.source || '');
    const sourceIsStrong = source.indexOf('ridge') !== -1 || source.indexOf('hysteresis') !== -1 || source.indexOf('filled') !== -1;
    const boxToPolygon = originalBoxArea / originalArea;
    if (!sourceIsStrong && boxToPolygon < 1.22 && originalArea > 0.0022) return null;

    const pad = clamp(Math.sqrt(originalBoxArea) * 0.34, 0.01, sourceIsStrong ? 0.07 : 0.052);
    const bounds = expandNormalizedBounds(originalBounds, pad);
    const minX = clamp(Math.floor(bounds.minX * width), 0, width - 2);
    const minY = clamp(Math.floor(bounds.minY * height), 0, height - 2);
    const maxX = clamp(Math.ceil(bounds.maxX * width), minX + 2, width);
    const maxY = clamp(Math.ceil(bounds.maxY * height), minY + 2, height);
    const windowPixelCount = Math.max(0, (maxX - minX) * (maxY - minY));
    if (windowPixelCount < 12 || windowPixelCount > total * 0.22) return null;

    const rawValues = collectSortedFieldValuesInPixelBounds(rawField, width, height, minX, minY, maxX, maxY, false);
    const rawBorder = collectSortedFieldValuesInPixelBounds(rawField, width, height, minX, minY, maxX, maxY, true);
    if (!rawValues.length || rawBorder.length < 4) return null;
    let supportField = context && context.roofContrastField;
    if (!supportField || supportField.length < total) {
        supportField = new Float32Array(total);
        for (let y = minY; y < maxY; y += 1) {
            for (let x = minX; x < maxX; x += 1) {
                const index = y * width + x;
                supportField[index] =
                    clamp(rawField[index], 0, 1) * 0.34 +
                    clamp(contourField && contourField[index], 0, 1) * 0.3 +
                    clamp(detailField && detailField[index], 0, 1) * 0.1 +
                    clamp(ridgeField && ridgeField[index], 0, 1) * 0.26;
            }
        }
    }
    const supportValues = collectSortedFieldValuesInPixelBounds(supportField, width, height, minX, minY, maxX, maxY, false);
    const supportBorder = collectSortedFieldValuesInPixelBounds(supportField, width, height, minX, minY, maxX, maxY, true);
    const rawBorderMid = sortedQuantile(rawBorder, 0.5);
    const rawBorderLow = sortedQuantile(rawBorder, 0.22);
    const rawBorderHigh = sortedQuantile(rawBorder, 0.78);
    const rawSpread = Math.max(sortedQuantile(rawValues, 0.82) - sortedQuantile(rawValues, 0.18), rawBorderHigh - rawBorderLow, 0.035);
    const supportFloor = Math.max(sortedQuantile(supportBorder, 0.72), sortedQuantile(supportValues, 0.42), 0.06);
    const center = area && area.centroid || centroidFromPoints(area.points);
    const centerX = clamp(Math.floor(clamp(toNumber(center && center.x, 0.5), 0, 1) * width), minX, maxX - 1);
    const centerY = clamp(Math.floor(clamp(toNumber(center && center.y, 0.5), 0, 1) * height), minY, maxY - 1);
    const centerIndex = centerY * width + centerX;
    const originalMinX = clamp(Math.floor(originalBounds.minX * width), minX, maxX - 1);
    const originalMinY = clamp(Math.floor(originalBounds.minY * height), minY, maxY - 1);
    const originalMaxX = clamp(Math.ceil(originalBounds.maxX * width), originalMinX + 1, maxX);
    const originalMaxY = clamp(Math.ceil(originalBounds.maxY * height), originalMinY + 1, maxY);
    let seedIndex = centerIndex;
    let seedScore = -1;
    for (let y = originalMinY; y < originalMaxY; y += 1) {
        for (let x = originalMinX; x < originalMaxX; x += 1) {
            const index = y * width + x;
            const rawDelta = Math.abs(clamp(rawField[index], 0, 1) - rawBorderMid);
            const score = rawDelta * 0.44 + clamp(supportField[index], 0, 1) * 0.56;
            if (score > seedScore) {
                seedScore = score;
                seedIndex = index;
            }
        }
    }
    if (seedScore < 0.045) return null;

    const visited = new Uint8Array(total);
    const mark = new Uint8Array(total);
    const queue = new Int32Array(total);
    const maxPoints = clamp(Math.round(toNumber(context && context.maxPointsPerArea, 80)), 16, 160);
    const minPixels = Math.max(6, Math.round(total * 0.00008));
    const maxPixels = Math.max(minPixels + 1, Math.round(total * 0.18));
    const rawMargins = [
        clamp(rawSpread * 0.34, 0.028, 0.12),
        clamp(rawSpread * 0.24, 0.022, 0.095),
        clamp(rawSpread * 0.19, 0.024, 0.078)
    ];
    const supportScales = [1, 0.84, 0.68];

    function acceptsPixel(index, rawMargin, supportScale) {
        const x = index % width;
        const y = Math.floor(index / width);
        if (x <= minX || y <= minY || x >= maxX - 1 || y >= maxY - 1) return false;
        const raw = clamp(rawField[index], 0, 1);
        const support = clamp(supportField[index], 0, 1);
        const rawDelta = Math.abs(raw - rawBorderMid);
        const aboveBackground = raw >= rawBorderMid + rawMargin * 0.55;
        const belowBackground = raw <= rawBorderMid - rawMargin * 0.72;
        const supportThreshold = supportFloor * supportScale;
        if ((aboveBackground || belowBackground) && support >= supportThreshold * 0.42) return true;
        if (rawDelta >= rawMargin && support >= supportThreshold * 0.36) return true;
        return support >= Math.max(0.12, supportThreshold * 1.12) && rawDelta >= rawMargin * 0.72;
    }

    for (let attempt = 0; attempt < rawMargins.length; attempt += 1) {
        const rawMargin = rawMargins[attempt];
        const supportScale = supportScales[attempt];
        visited.fill(0);
        let startIndex = seedIndex;
        if (!acceptsPixel(startIndex, rawMargin, supportScale)) {
            let bestAcceptedScore = -1;
            for (let y = originalMinY; y < originalMaxY; y += 1) {
                for (let x = originalMinX; x < originalMaxX; x += 1) {
                    const index = y * width + x;
                    if (!acceptsPixel(index, rawMargin, supportScale)) continue;
                    const score = Math.abs(clamp(rawField[index], 0, 1) - rawBorderMid) + clamp(supportField[index], 0, 1);
                    if (score > bestAcceptedScore) {
                        bestAcceptedScore = score;
                        startIndex = index;
                    }
                }
            }
            if (bestAcceptedScore < 0) continue;
        }

        let head = 0;
        let tail = 0;
        let sumRawDelta = 0;
        let sumSupport = 0;
        let sumX = 0;
        let sumY = 0;
        const pixels = [];
        queue[tail] = startIndex;
        tail += 1;
        visited[startIndex] = 1;
        while (head < tail) {
            const current = queue[head];
            head += 1;
            if (!acceptsPixel(current, rawMargin, supportScale)) continue;
            pixels.push(current);
            mark[current] = 1;
            const x = current % width;
            const y = Math.floor(current / width);
            sumX += x;
            sumY += y;
            sumRawDelta += Math.abs(clamp(rawField[current], 0, 1) - rawBorderMid);
            sumSupport += clamp(supportField[current], 0, 1);
            if (pixels.length > maxPixels) break;
            for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                    if (!dx && !dy) continue;
                    const nx = x + dx;
                    const ny = y + dy;
                    if (nx < minX || ny < minY || nx >= maxX || ny >= maxY) continue;
                    const neighbor = ny * width + nx;
                    if (visited[neighbor]) continue;
                    visited[neighbor] = 1;
                    queue[tail] = neighbor;
                    tail += 1;
                }
            }
        }
        if (pixels.length < minPixels || pixels.length > maxPixels) {
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            continue;
        }
        const polygon = buildPolygonFromComponent(pixels, mark, width, height, maxPoints);
        const bridgedArea = polygonArea(polygon);
        const bridgedBounds = polygonBounds(polygon);
        const bridgedBoxArea = boundsArea(bridgedBounds);
        const bridgedWidth = Math.max(0.0001, bridgedBounds.maxX - bridgedBounds.minX);
        const bridgedHeight = Math.max(0.0001, bridgedBounds.maxY - bridgedBounds.minY);
        const bridgedAspect = Math.max(bridgedWidth / bridgedHeight, bridgedHeight / bridgedWidth);
        const overlap = boundsOverlapRatio(originalBounds, bridgedBounds);
        pixels.forEach((pixel) => { mark[pixel] = 0; });
        if (polygon.length < 3) continue;
        if (bridgedArea <= originalArea * 1.12 || bridgedArea > originalBoxArea * 4.1) continue;
        if (bridgedBoxArea > Math.max(0.018, originalBoxArea * 4.8) || bridgedBoxArea > 0.22) continue;
        if (bridgedAspect > 7.4 || overlap < 0.48) continue;
        const meanRawDelta = sumRawDelta / pixels.length;
        const meanSupport = sumSupport / pixels.length;
        if (meanRawDelta < rawMargin * 0.58 && meanSupport < supportFloor * 0.9) continue;
        return Object.assign({}, area, {
            points: polygon,
            source: String(area && area.source || 'depth') + '-roof-contrast',
            confidence: Math.round(clamp(toNumber(area && area.confidence, 0.5) + meanSupport * 0.035 - attempt * 0.025, 0.08, 0.95) * 100) / 100,
            centroid: {
                x: Math.round((sumX / pixels.length) / width * 10000) / 10000,
                y: Math.round((sumY / pixels.length) / height * 10000) / 10000
            },
            score: Math.round(Math.max(meanSupport, meanRawDelta) * 1000) / 1000,
            pixelCount: pixels.length
        });
    }
    return null;
}

function buildFaithfulRoofContrastAreas(areas, context, maxAreas) {
    const sourceAreas = (Array.isArray(areas) ? areas : []).filter((area) => {
        if (!area || !Array.isArray(area.points) || area.points.length < 3) return false;
        const source = String(area && area.source || '');
        return source.indexOf('ridge') !== -1 ||
            source.indexOf('hysteresis') !== -1 ||
            source.indexOf('raw-local') !== -1 ||
            source === 'contour' ||
            source === 'detail' ||
            source === 'peak';
    }).sort((a, b) => {
        if (toNumber(b && b.confidence, 0) !== toNumber(a && a.confidence, 0)) {
            return toNumber(b && b.confidence, 0) - toNumber(a && a.confidence, 0);
        }
        return toNumber(b && b.pixelCount, 0) - toNumber(a && a.pixelCount, 0);
    });
    const limit = Math.max(1, Math.round(toNumber(maxAreas, 24)));
    const bridged = [];
    for (let index = 0; index < sourceAreas.length && bridged.length < limit; index += 1) {
        const candidate = buildFaithfulRoofContrastArea(sourceAreas[index], context);
        if (!candidate || isDuplicateArea(candidate, bridged)) continue;
        bridged.push(candidate);
    }
    return bridged;
}

function fillFaithfulDepthAreaIfEdgeLike(area, totalPixels, context) {
    if (!area || !Array.isArray(area.points) || area.points.length < 3) return area;
    const source = String(area && area.source || '');
    const isFillCandidate = source === 'detail' || source === 'contour' || source === 'peak';
    if (!isFillCandidate) return area;
    const bounds = polygonBounds(area.points);
    const boxArea = boundsArea(bounds);
    const polygonSize = Math.max(0.000001, polygonArea(area.points));
    const boxToPolygon = boxArea / polygonSize;
    const width = Math.max(0.0001, bounds.maxX - bounds.minX);
    const height = Math.max(0.0001, bounds.maxY - bounds.minY);
    const aspect = Math.max(width / height, height / width);
    if (boxArea < 0.00014 || boxArea > 0.11 || aspect > 5.8) return area;
    if (boxToPolygon < 1.65 && polygonSize > 0.0012) return area;
    const fields = [
        { field: context && context.rawField, thresholdScale: 0.5 },
        { field: context && context.contourField, thresholdScale: 0.54 },
        { field: context && context.detailField, thresholdScale: 0.58 }
    ];
    for (let index = 0; index < fields.length; index += 1) {
        const filled = buildFaithfulFilledComponentArea(area, fields[index].field, context, fields[index].thresholdScale);
        if (filled && isFaithfulDepthAreaAllowed(filled, totalPixels)) return filled;
    }
    return area;
}

function relabelFaithfulDepthAreas(areas, totalPixels, maxAreas, fillContext) {
    const width = Math.max(1, Math.round(toNumber(fillContext && fillContext.width, 1)));
    const height = Math.max(1, Math.round(toNumber(fillContext && fillContext.height, 1)));
    const total = width * height;
    const alignmentContext = Object.assign({}, fillContext || {}, {
        rawAlignScratch: {
            visited: new Uint8Array(total),
            mark: new Uint8Array(total),
            queue: new Int32Array(total)
        }
    });
    const normalized = (Array.isArray(areas) ? areas : []).map((area) => {
        const filled = fillFaithfulDepthAreaIfEdgeLike(area, totalPixels, alignmentContext);
        return buildFaithfulRawDepthAlignedArea(filled, alignmentContext, totalPixels);
    }).filter((area) => {
        return !!area;
    }).filter((area) => {
        return isFaithfulDepthAreaAllowed(area, totalPixels);
    }).map((area) => {
        const altitudeM = Math.round(toNumber(area && area.altitudeM, 0) * 10) / 10;
        const source = String(area && area.source || 'depth').replace(/^faithful-depth-/, '');
        const confidence = clamp(toNumber(area && area.confidence, 0.5) + 0.05, 0.08, 0.98);
        return Object.assign({}, area, {
            altitudeM,
            label: 'Faithful Depth ' + formatSignedMeters(altitudeM),
            confidence: Math.round(confidence * 100) / 100,
            source: 'faithful-depth-' + source
        });
    });
    return mergeFaithfulDepthAreas(normalized, Math.max(1, Math.round(toNumber(maxAreas, 24))));
}

function collectFaithfulDepthAreas(extracted, message, pixels) {
    const width = Math.max(1, Math.round(toNumber(extracted && extracted.width, 1)));
    const height = Math.max(1, Math.round(toNumber(extracted && extracted.height, 1)));
    const total = width * height;
    const sensitivity = sanitizeAiHeightSensitivity(message && message.sensitivity);
    const maxAreas = clamp(Math.round(toNumber(message && message.maxAreas, 72)), 1, 96);
    const maxPointsPerArea = clamp(Math.round(toNumber(message && message.maxPointsPerArea, 72)), 16, 128);
    const rawField = boxBlurFloat(extracted && extracted.scores, width, height, sensitivity >= 2.4 ? 0 : 1);
    const localField = buildFaithfulLocalDepthField(rawField, width, height, sensitivity);
    const terrainField = buildDepthTerrainField(rawField, width, height, sensitivity);
    const contourField = blendScoreFields(blendScoreFields(rawField, terrainField, 0.26), localField, 0.3);
    const detailField = buildFaithfulStructureGuidedField(rawField, localField, pixels, width, height);
    const growField = blendScoreFields(rawField, localField, 0.2);
    const ridgeField = blendScoreFields(blendScoreFields(rawField, localField, 0.22), detailField, 0.24);
    const roofContrastField = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        roofContrastField[index] =
            clamp(rawField[index], 0, 1) * 0.34 +
            clamp(contourField[index], 0, 1) * 0.3 +
            clamp(detailField[index], 0, 1) * 0.1 +
            clamp(ridgeField[index], 0, 1) * 0.26;
    }
    normalizeScores(roofContrastField);
    const commonOptions = Object.assign({}, message || {}, {
        sensitivity,
        maxPointsPerArea
    });
    const hysteresisAreas = collectFaithfulHysteresisAreas(contourField, growField, width, height, Object.assign({}, commonOptions, {
        maxAreas: Math.max(12, Math.ceil(maxAreas * 0.72)),
        seedFloor: sensitivity >= 2.25 ? 0.2 : 0.18,
        minPixels: Math.max(5, Math.round(total * clamp(0.00032 - (sensitivity - 1) * 0.00006, 0.00008, 0.00032))),
        minArea: 0.00004,
        maxArea: 0.32,
        maxPixelShare: 0.18
    }), 'hysteresis');
    const subtleHysteresisAreas = collectFaithfulHysteresisAreas(detailField, blendScoreFields(rawField, detailField, 0.18), width, height, Object.assign({}, commonOptions, {
        maxAreas: Math.max(8, Math.ceil(maxAreas * 0.44)),
        seedFloor: sensitivity >= 2.25 ? 0.16 : 0.14,
        minPixels: Math.max(5, Math.round(total * 0.0001)),
        minArea: 0.00003,
        maxArea: 0.16,
        maxPixelShare: 0.12
    }), 'subtle-hysteresis').map((area) => Object.assign({}, area, {
        confidence: Math.round(clamp(toNumber(area && area.confidence, 0.42) * 0.86, 0.08, 0.78) * 100) / 100
    }));
    const ridgeBridgeAreas = collectFaithfulHysteresisAreas(ridgeField, ridgeField, width, height, Object.assign({}, commonOptions, {
        maxAreas: Math.max(10, Math.ceil(maxAreas * 0.56)),
        seedFloor: sensitivity >= 2.25 ? 0.17 : 0.15,
        minPixels: Math.max(6, Math.round(total * 0.00012)),
        minArea: 0.000035,
        maxArea: 0.26,
        maxPixelShare: 0.15
    }), 'ridge-bridge').map((area) => Object.assign({}, area, {
        confidence: Math.round(clamp(toNumber(area && area.confidence, 0.44) * 0.92, 0.08, 0.84) * 100) / 100
    }));
    const contourAreas = collectAreas(contourField, width, height, Object.assign({}, commonOptions, {
        maxAreas: Math.max(12, Math.ceil(maxAreas * 0.82)),
        maxAreasCap: 96,
        thresholdLevels: sensitivity >= 2.25
            ? [0.92, 0.82, 0.72, 0.62, 0.52, 0.43, 0.35]
            : [0.9, 0.78, 0.67, 0.57, 0.47, 0.38, 0.31],
        minThreshold: 0.08,
        minThresholdDelta: 0.012,
        minPixels: Math.max(6, Math.round(total * clamp(0.00105 - (sensitivity - 1) * 0.00026, 0.00016, 0.00105))),
        minArea: clamp(0.00024 - (sensitivity - 1) * 0.000045, 0.000045, 0.00024),
        maxArea: 0.72
    })).map((area) => Object.assign({}, area, { source: 'contour' }));
    const peakAreas = collectPeakAreas(contourField, width, height, Object.assign({}, commonOptions, {
        maxAreas: Math.max(8, Math.ceil(maxAreas * 0.52))
    }), 'Faithful Depth Peak', 'peak');
    const detailAreas = collectAreas(detailField, width, height, Object.assign({}, commonOptions, {
        maxAreas: Math.max(10, Math.ceil(maxAreas * 0.72)),
        maxAreasCap: 96,
        thresholdLevels: sensitivity >= 2.25
            ? [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.32, 0.25, 0.19]
            : [0.88, 0.76, 0.64, 0.54, 0.44, 0.35, 0.28, 0.22, 0.17],
        minThreshold: 0.045,
        minThresholdDelta: 0.01,
        minPixels: Math.max(5, Math.round(total * clamp(0.00086 - (sensitivity - 1) * 0.00022, 0.00012, 0.00086))),
        minArea: clamp(0.00018 - (sensitivity - 1) * 0.000036, 0.000035, 0.00018),
        maxArea: 0.38
    })).map((area) => Object.assign({}, area, {
        source: 'detail',
        confidence: Math.round(clamp(toNumber(area && area.confidence, 0.5) * 0.9, 0.08, 0.9) * 100) / 100
    }));
    const rawBandAreas = collectAreas(rawField, width, height, Object.assign({}, commonOptions, {
        maxAreas: Math.max(8, Math.ceil(maxAreas * 0.5)),
        maxAreasCap: 96,
        maxPointsPerArea: Math.min(96, Math.max(24, maxPointsPerArea)),
        thresholdLevels: [0.9, 0.78, 0.66, 0.56, 0.46, 0.37, 0.29],
        minThreshold: 0.08,
        minThresholdDelta: 0.012,
        minPixels: Math.max(6, Math.round(total * 0.0002)),
        minArea: 0.00005,
        maxArea: 0.78
    })).map((area) => Object.assign({}, area, {
        source: 'raw-band',
        confidence: Math.round(clamp(toNumber(area && area.confidence, 0.5) * 0.94, 0.08, 0.92) * 100) / 100
    }));
    const rawLocalRecallField = blendScoreFields(localField, contourField, 0.18);
    const rawLocalRecallAreas = collectFaithfulHysteresisAreas(rawLocalRecallField, blendScoreFields(rawField, rawLocalRecallField, 0.32), width, height, Object.assign({}, commonOptions, {
        maxAreas: Math.max(12, Math.ceil(maxAreas * 0.44)),
        seedFloor: sensitivity >= 2.25 ? 0.135 : 0.12,
        minPixels: Math.max(5, Math.round(total * 0.000075)),
        minArea: 0.000028,
        maxArea: 0.14,
        maxPixelShare: 0.08
    }), 'raw-local-recall').map((area) => Object.assign({}, area, {
        confidence: Math.round(clamp(toNumber(area && area.confidence, 0.42) * 0.8, 0.08, 0.74) * 100) / 100
    }));
    const subtleDetailAreas = collectAreas(detailField, width, height, Object.assign({}, commonOptions, {
        maxAreas: Math.max(6, Math.ceil(maxAreas * 0.32)),
        maxAreasCap: 64,
        thresholdLevels: [0.58, 0.5, 0.42, 0.34, 0.27, 0.21, 0.16],
        minThreshold: 0.035,
        minThresholdDelta: 0.008,
        minPixels: Math.max(5, Math.round(total * 0.00012)),
        minArea: 0.000035,
        maxArea: 0.16
    })).map((area) => Object.assign({}, area, {
        source: 'subtle-detail',
        confidence: Math.round(clamp(toNumber(area && area.confidence, 0.42) * 0.82, 0.08, 0.78) * 100) / 100
    }));
    const roofContrastAreas = buildFaithfulRoofContrastAreas(
        ridgeBridgeAreas.concat(hysteresisAreas).concat(subtleHysteresisAreas).concat(rawLocalRecallAreas).concat(contourAreas).concat(detailAreas).concat(peakAreas),
        {
            rawField,
            contourField,
            detailField,
            growField,
            ridgeField,
            roofContrastField,
            width,
            height,
            maxPointsPerArea
        },
        Math.max(8, Math.ceil(maxAreas * 0.5))
    );
    let candidatePool = roofContrastAreas
        .concat(hysteresisAreas)
        .concat(ridgeBridgeAreas)
        .concat(rawLocalRecallAreas)
        .concat(peakAreas)
        .concat(contourAreas)
        .concat(detailAreas)
        .concat(rawBandAreas)
        .concat(subtleHysteresisAreas)
        .concat(subtleDetailAreas);
    const candidatePoolLimit = Math.max(180, maxAreas * 5);
    if (candidatePool.length > candidatePoolLimit) {
        candidatePool = candidatePool.slice(0, candidatePoolLimit);
    }
    if (candidatePool.length < Math.min(6, Math.ceil(maxAreas * 0.18))) {
        const invertedField = blendScoreFields(invertScores(rawField), buildDepthTerrainField(invertScores(rawField), width, height, sensitivity), 0.28);
        const invertedAreas = collectPeakAreas(invertedField, width, height, Object.assign({}, commonOptions, {
            maxAreas: Math.max(4, Math.ceil(maxAreas * 0.22))
        }), 'Faithful Depth Inverted', 'inverted').map((area) => Object.assign({}, area, {
            confidence: Math.round(clamp(toNumber(area && area.confidence, 0.42) * 0.82, 0.08, 0.78) * 100) / 100
        }));
        candidatePool = candidatePool.concat(invertedAreas);
    }
    return relabelFaithfulDepthAreas(candidatePool, total, maxAreas, {
        rawField,
        contourField,
        detailField,
        growField,
        ridgeField,
        roofContrastField,
        width,
        height,
        maxPointsPerArea
    });
}

async function runDepthEstimatorWithFallback(imageUrl, qualityMode, requestId) {
    let fallbackLevel = '';
    let lastError = null;
    const fallbackChain = [];
    for (let attemptIndex = 0; attemptIndex < 3; attemptIndex += 1) {
        const loaded = await loadDepthEstimator(requestId, qualityMode, fallbackLevel);
        normalizeDepthFallbackChain(loaded && loaded.attemptedModels).forEach((entry) => {
            fallbackChain.push(entry);
        });
        try {
            const result = await loaded.estimator(imageUrl);
            return { loaded, result, fallbackChain };
        } catch (error) {
            lastError = error;
            fallbackChain.push({
                modelId: String(loaded && loaded.modelId || ''),
                backend: String(loaded && loaded.backend || ''),
                device: '',
                dtype: '',
                status: 'inference-failed',
                error: String(error && error.message || error || 'DEPTH_MODEL_INFERENCE_FAILED')
            });
            depthEstimatorPromise = null;
            depthEstimatorKey = '';
            if (loaded && loaded.modelId === DEPTH_MODEL_LARGE_ID) {
                fallbackLevel = 'base';
                postProgress(requestId, 'Large model failed; trying Base fallback in browser');
            } else if (loaded && loaded.modelId === DEPTH_MODEL_PRIMARY_ID) {
                fallbackLevel = 'small';
                postProgress(requestId, 'Base model failed; trying Small fallback in browser');
            } else {
                throw error;
            }
        }
    }
    throw lastError || new Error('DEPTH_MODEL_INFERENCE_FAILED');
}

function centroidFromPoints(points) {
    const source = Array.isArray(points) ? points : [];
    if (!source.length) return { x: 0.5, y: 0.5 };
    let sumX = 0;
    let sumY = 0;
    source.forEach((point) => {
        sumX += clamp(toNumber(point && point.x, 0.5), 0, 1);
        sumY += clamp(toNumber(point && point.y, 0.5), 0, 1);
    });
    return {
        x: roundNorm(sumX / source.length),
        y: roundNorm(sumY / source.length)
    };
}

function buildBoundsAroundNormalizedPoint(point, halfWidth, halfHeight) {
    const x = clamp(toNumber(point && point.x, 0.5), 0, 1);
    const y = clamp(toNumber(point && point.y, 0.5), 0, 1);
    const hx = clamp(toNumber(halfWidth, 0.2), 0.02, 0.48);
    const hy = clamp(toNumber(halfHeight, hx), 0.02, 0.48);
    return sanitizeNormalizedRegion({
        minX: x - hx,
        minY: y - hy,
        maxX: x + hx,
        maxY: y + hy
    });
}

function normalizePromptPointList(points, sourceRegion) {
    return (Array.isArray(points) ? points : []).map((point) => {
        return mapFullPointToRegion(point, sourceRegion);
    }).filter((point) => {
        return point && Number.isFinite(point.x) && Number.isFinite(point.y);
    });
}

function estimateAssistAltitudeM(bounds, context, existingArea) {
    if (existingArea && Number.isFinite(Number(existingArea.altitudeM))) {
        return Math.round(toNumber(existingArea.altitudeM, 0) * 10) / 10;
    }
    const groundHeightM = toNumber(context && context.groundHeightM, 0);
    const maxHeightM = Math.max(0, toNumber(context && context.maxHeightM, 12));
    const stats = sampleFeatureStatsForBounds(bounds, context && context.imageFeatures, context && context.width, context && context.height);
    const terrain = sampleFieldMeanInBounds(context && context.terrainField, context && context.width, context && context.height, bounds);
    const featureSignal = Math.max(stats.meanRoof, stats.meanStructure);
    const ratio = clamp(0.31 + terrain * 0.24 + featureSignal * 0.22 + stats.meanPerspective * 0.22 - stats.meanRoad * 0.12 - stats.meanPerspectiveGround * 0.08, 0.18, 0.9);
    return Math.round((groundHeightM + maxHeightM * ratio) * 2) / 2;
}

function buildAssistPromptPoints(mode, positivePoints, bounds, promptBox, existingPoints) {
    const positives = [];
    (Array.isArray(positivePoints) ? positivePoints : []).forEach((point) => {
        if (point && point.label) {
            positives.push({ x: roundNorm(point.x), y: roundNorm(point.y), label: 1 });
        }
    });
    if (mode === 'refine-selected' && Array.isArray(existingPoints) && existingPoints.length >= 3) {
        const step = Math.max(1, Math.floor(existingPoints.length / 4));
        for (let index = 0; index < existingPoints.length && positives.length < 4; index += step) {
            const point = existingPoints[index];
            positives.push({ x: roundNorm(point.x), y: roundNorm(point.y), label: 1 });
        }
    }
    if (!positives.length) {
        const center = centroidFromPoints(buildBoxPolygonFromNormalizedBounds(bounds));
        positives.push({ x: center.x, y: center.y, label: 1 });
    }
    const negatives = buildPromptNegativesAroundBounds(bounds, promptBox, positives[0], 6);
    return positives.slice(0, 4).concat(negatives);
}

function buildAssistCandidate(message, context) {
    const assistMode = normalizeAssistMode(message && message.assistMode);
    const sourceRegion = sanitizeNormalizedRegion(message && message.sourceRegion);
    const promptPoints = normalizePromptPointList(message && message.promptPoints, sourceRegion);
    const existingArea = message && message.existingArea || null;
    let points = [];
    let promptBounds = null;
    let centroid = null;
    let featureLabel = normalizeDetectorLabel(existingArea && existingArea.featureLabel || 'feature');
    let source = 'ai-height-assist-candidate';
    if (assistMode === 'refine-selected') {
        points = (Array.isArray(existingArea && existingArea.points) ? existingArea.points : []).map((point) => {
            return mapFullPointToRegion(point, sourceRegion);
        }).filter(Boolean);
        if (points.length < 3) return null;
        promptBounds = mapFullBoundsToRegion(message && message.promptBox || polygonBounds(existingArea.points), sourceRegion);
        centroid = centroidFromPoints(points);
        source = 'ai-height-assist-refine-candidate';
    } else if (assistMode === 'box') {
        promptBounds = mapFullBoundsToRegion(message && message.promptBox || sourceRegion, sourceRegion);
        points = buildBoxPolygonFromNormalizedBounds(promptBounds);
        centroid = centroidFromPoints(points);
    } else if (assistMode === 'point') {
        const point = promptPoints.find((candidate) => candidate && candidate.label) || promptPoints[0] || { x: 0.5, y: 0.5, label: 1 };
        promptBounds = buildBoundsAroundNormalizedPoint(point, 0.22, 0.22);
        points = buildBoxPolygonFromNormalizedBounds(promptBounds);
        centroid = { x: roundNorm(point.x), y: roundNorm(point.y) };
    } else {
        return null;
    }
    const candidateBounds = polygonBounds(points);
    const promptBox = expandNormalizedBounds(promptBounds || candidateBounds, assistMode === 'point' ? 0.08 : 0.035);
    const altitudeM = estimateAssistAltitudeM(candidateBounds, context, existingArea);
    const stats = sampleFeatureStatsForBounds(candidateBounds, context && context.imageFeatures, context && context.width, context && context.height);
    const confidence = clamp(toNumber(existingArea && existingArea.confidence, 0.62) * 0.52 + Math.max(stats.meanRoof, stats.meanStructure) * 0.28 + 0.18, 0.18, 0.88);
    const title = titleCaseFeatureLabel(featureLabel);
    const positivePromptPoints = assistMode === 'box'
        ? [{ x: centroid.x, y: centroid.y, label: 1 }].concat(promptPoints.filter((point) => point && point.label).slice(0, 2))
        : promptPoints.length ? promptPoints : [{ x: centroid.x, y: centroid.y, label: 1 }];
    return {
        points,
        altitudeM,
        label: assistMode === 'refine-selected' && existingArea && existingArea.label
            ? String(existingArea.label)
            : 'AI Assisted ' + title + ' ' + formatSignedMeters(altitudeM),
        confidence: Math.round(confidence * 100) / 100,
        centroid,
        source,
        featureLabel,
        score: Math.round(confidence * 1000) / 1000,
        pixelCount: Math.round(boundsArea(candidateBounds) * Math.max(1, toNumber(context && context.width, 1)) * Math.max(1, toNumber(context && context.height, 1))),
        samPromptBox: promptBox,
        samPromptPoints: buildAssistPromptPoints(assistMode, positivePromptPoints, candidateBounds, promptBox, points)
    };
}

function decorateAssistArea(area, candidate, assistMode, source) {
    if (!area || !Array.isArray(area.points) || area.points.length < 3) return null;
    const altitudeM = Math.round(toNumber(candidate && candidate.altitudeM, area.altitudeM) * 10) / 10;
    const label = assistMode === 'refine-selected' && candidate && candidate.label
        ? String(candidate.label)
        : 'AI Assisted ' + titleCaseFeatureLabel(candidate && candidate.featureLabel || area.featureLabel || 'feature') + ' ' + formatSignedMeters(altitudeM);
    return Object.assign({}, area, {
        altitudeM,
        label,
        confidence: Math.round(clamp(Math.max(toNumber(area.confidence, 0.5), toNumber(candidate && candidate.confidence, 0.5) * 0.92), 0.12, 0.96) * 100) / 100,
        source: source || (assistMode === 'refine-selected' ? 'sam-assist-refine' : 'sam-assist-feature'),
        featureLabel: normalizeDetectorLabel(candidate && candidate.featureLabel || area.featureLabel || 'feature')
    });
}

function buildAssistFallbackAreas(candidate, context, assistMode, message) {
    if (!candidate || assistMode === 'refine-selected') return [];
    const imageFeatures = context && context.imageFeatures || {};
    const width = Math.max(1, Math.round(toNumber(context && context.width, 1)));
    const height = Math.max(1, Math.round(toNumber(context && context.height, 1)));
    const base = imageFeatures.structure || imageFeatures.roof || context && context.terrainField;
    if (!base || !base.length) return [];
    const featureField = suppressScoreField(
        blendScoreFields(base, imageFeatures.roof || base, 0.3),
        combineMaskFields(imageFeatures.road, imageFeatures.shadow, 0.4),
        0.22
    );
    const promptBounds = sanitizeNormalizedRegion(candidate.samPromptBox || polygonBounds(candidate.points));
    const localAreas = collectSemanticAreas(featureField, width, height, {
        groundHeightM: toNumber(message && message.groundHeightM, 0),
        maxHeightM: Math.max(0, toNumber(message && message.maxHeightM, 12)),
        sensitivity: Math.max(2.15, toNumber(message && message.sensitivity, 1.8)),
        maxAreas: 8,
        maxAreasCap: 10,
        maxPointsPerArea: 56,
        excludeMask: combineMaskFields(imageFeatures.road, imageFeatures.shadow, 0.44)
    }, 'AI Assisted Feature', 'ai-height-assist-fallback').filter((area) => {
        const bounds = polygonBounds(area && area.points);
        const overlap = boundsOverlapRatio(bounds, promptBounds);
        const centerInside = isPointInsideBounds(area && area.centroid, promptBounds);
        return (centerInside || overlap > 0.26) && boundsArea(bounds) < Math.max(0.001, boundsArea(promptBounds) * 0.78);
    }).map((area) => {
        return decorateAssistArea(area, candidate, assistMode, 'ai-height-assist-fallback');
    }).filter(Boolean);
    localAreas.sort((a, b) => {
        const adx = toNumber(a && a.centroid && a.centroid.x, 0.5) - toNumber(candidate && candidate.centroid && candidate.centroid.x, 0.5);
        const ady = toNumber(a && a.centroid && a.centroid.y, 0.5) - toNumber(candidate && candidate.centroid && candidate.centroid.y, 0.5);
        const bdx = toNumber(b && b.centroid && b.centroid.x, 0.5) - toNumber(candidate && candidate.centroid && candidate.centroid.x, 0.5);
        const bdy = toNumber(b && b.centroid && b.centroid.y, 0.5) - toNumber(candidate && candidate.centroid && candidate.centroid.y, 0.5);
        const ar = toNumber(a && a.confidence, 0) - Math.sqrt(adx * adx + ady * ady);
        const br = toNumber(b && b.confidence, 0) - Math.sqrt(bdx * bdx + bdy * bdy);
        return br - ar;
    });
    return localAreas.slice(0, 3).map((area) => {
        return Object.assign({}, area, {
            points: simplifyClosedPolygon(Array.isArray(area && area.points) ? area.points : [], getSamRoofPointLimit(polygonArea(area && area.points))),
            source: 'ai-height-assist-fallback'
        });
    }).filter((area) => {
        return isFeatureFallbackCandidateAllowed(area, context) && polygonArea(area.points) > 0.00004;
    }).slice(0, 1);
}

function normalizeLevelAssistSamples(raw, sourceRegion) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const region = sanitizeNormalizedRegion(sourceRegion || source.sourceRegion);
    return (Array.isArray(source.samples) ? source.samples : []).map((sample, index) => {
        const rawPoint = sample && (sample.point || sample);
        let point = rawPoint ? mapFullPointToRegion(rawPoint, region) : null;
        let bounds = sample && sample.bounds ? mapFullBoundsToRegion(sample.bounds, region) : null;
        if (!point && bounds) {
            point = {
                x: roundNorm((bounds.minX + bounds.maxX) / 2),
                y: roundNorm((bounds.minY + bounds.maxY) / 2),
                label: 1
            };
        }
        if (!point) return null;
        return {
            index,
            label: String(sample && sample.label || ('L' + index)).trim() || ('L' + index),
            point: { x: clamp(toNumber(point.x, 0.5), 0, 1), y: clamp(toNumber(point.y, 0.5), 0, 1) },
            bounds,
            altitudeM: Number.isFinite(Number(sample && sample.altitudeM))
                ? Math.round(clamp(toNumber(sample.altitudeM, 0), -10000, 10000) * 10) / 10
                : null
        };
    }).filter(Boolean).slice(0, 24);
}

function buildLevelAssistFields(pixels) {
    const width = Math.max(1, Math.round(toNumber(pixels && pixels.width, 1)));
    const height = Math.max(1, Math.round(toNumber(pixels && pixels.height, 1)));
    const total = width * height;
    const data = pixels && pixels.data || [];
    const r = new Float32Array(total);
    const g = new Float32Array(total);
    const b = new Float32Array(total);
    const luma = new Float32Array(total);
    const chroma = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        const offset = index * 4;
        const red = toNumber(data[offset], 0) / 255;
        const green = toNumber(data[offset + 1], 0) / 255;
        const blue = toNumber(data[offset + 2], 0) / 255;
        const maxChannel = Math.max(red, green, blue);
        const minChannel = Math.min(red, green, blue);
        r[index] = red;
        g[index] = green;
        b[index] = blue;
        luma[index] = red * 0.2126 + green * 0.7152 + blue * 0.0722;
        chroma[index] = maxChannel - minChannel;
    }
    const imageFeatures = buildImageFeatureFields(pixels, width, height);
    const edge = new Float32Array(total);
    for (let index = 0; index < total; index += 1) {
        const outline = imageFeatures.outline && index < imageFeatures.outline.length ? clamp(imageFeatures.outline[index], 0, 1) : 0;
        const structure = imageFeatures.structure && index < imageFeatures.structure.length ? clamp(imageFeatures.structure[index], 0, 1) : 0;
        edge[index] = clamp(outline * 0.7 + structure * 0.42, 0, 1);
    }
    normalizeScores(edge);
    return { width, height, total, r, g, b, luma, chroma, edge, imageFeatures };
}

function getLevelAssistSamplePixels(sample, width, height) {
    const pixels = [];
    if (sample && sample.bounds) {
        const bounds = sanitizeNormalizedRegion(sample.bounds);
        const minX = clamp(Math.floor(bounds.minX * width), 0, width - 1);
        const minY = clamp(Math.floor(bounds.minY * height), 0, height - 1);
        const maxX = clamp(Math.ceil(bounds.maxX * width), minX, width - 1);
        const maxY = clamp(Math.ceil(bounds.maxY * height), minY, height - 1);
        for (let y = minY; y <= maxY; y += 1) {
            for (let x = minX; x <= maxX; x += 1) {
                pixels.push(y * width + x);
            }
        }
    }
    if (!pixels.length) {
        const centerX = clamp(Math.round(toNumber(sample && sample.point && sample.point.x, 0.5) * (width - 1)), 0, width - 1);
        const centerY = clamp(Math.round(toNumber(sample && sample.point && sample.point.y, 0.5) * (height - 1)), 0, height - 1);
        const radius = clamp(Math.round(Math.min(width, height) / 160), 2, 7);
        for (let dy = -radius; dy <= radius; dy += 1) {
            for (let dx = -radius; dx <= radius; dx += 1) {
                if (dx * dx + dy * dy > radius * radius) continue;
                const x = centerX + dx;
                const y = centerY + dy;
                if (x < 0 || y < 0 || x >= width || y >= height) continue;
                pixels.push(y * width + x);
            }
        }
    }
    return pixels;
}

function buildLevelAssistProfiles(samples, fields) {
    return (Array.isArray(samples) ? samples : []).map((sample, index) => {
        const pixels = getLevelAssistSamplePixels(sample, fields.width, fields.height);
        let r = 0;
        let g = 0;
        let b = 0;
        let luma = 0;
        let chroma = 0;
        const total = Math.max(1, pixels.length);
        pixels.forEach((pixel) => {
            r += fields.r[pixel];
            g += fields.g[pixel];
            b += fields.b[pixel];
            luma += fields.luma[pixel];
            chroma += fields.chroma[pixel];
        });
        return {
            index,
            label: sample && sample.label || ('L' + index),
            point: sample && sample.point,
            bounds: sample && sample.bounds,
            altitudeM: Number.isFinite(Number(sample && sample.altitudeM))
                ? Math.round(clamp(toNumber(sample.altitudeM, 0), -10000, 10000) * 10) / 10
                : null,
            seedPixels: pixels,
            r: r / total,
            g: g / total,
            b: b / total,
            luma: luma / total,
            chroma: chroma / total,
            x: clamp(toNumber(sample && sample.point && sample.point.x, 0.5), 0, 1),
            y: clamp(toNumber(sample && sample.point && sample.point.y, 0.5), 0, 1)
        };
    });
}

function getLevelAssistProfileByIndex(profiles, levelIndex) {
    const normalizedIndex = Math.round(toNumber(levelIndex, 0));
    const list = Array.isArray(profiles) ? profiles : [];
    for (let index = 0; index < list.length; index += 1) {
        if (Math.round(toNumber(list[index] && list[index].index, -1)) === normalizedIndex) return list[index];
    }
    return list[Math.max(0, Math.min(list.length - 1, normalizedIndex))] || null;
}

function getLevelAssistProfileAltitudeM(profile, profiles, message) {
    if (Number.isFinite(Number(profile && profile.altitudeM))) {
        return Math.round(clamp(toNumber(profile.altitudeM, 0), -10000, 10000) * 10) / 10;
    }
    const profileCount = Math.max(2, Array.isArray(profiles) ? profiles.length : 0);
    const levelIndex = Math.max(0, Math.round(toNumber(profile && profile.index, 0)));
    const ratio = profileCount <= 1 ? 0 : clamp(levelIndex / (profileCount - 1), 0, 1);
    const altitudeM = toNumber(message && message.groundHeightM, 0) + Math.max(0, toNumber(message && message.maxHeightM, 12)) * ratio;
    return Math.round(clamp(altitudeM, -10000, 10000) * 10) / 10;
}

function getLevelAssistProfileCost(fields, profile, index, nx, ny, spatialWeight, colorScale) {
    const dr = fields.r[index] - profile.r;
    const dg = fields.g[index] - profile.g;
    const db = fields.b[index] - profile.b;
    const dl = fields.luma[index] - profile.luma;
    const dc = fields.chroma[index] - profile.chroma;
    const dsx = toNumber(nx, profile.x) - profile.x;
    const dsy = toNumber(ny, profile.y) - profile.y;
    const colorDistance = Math.sqrt(dr * dr + dg * dg + db * db);
    return colorDistance * 0.62 * clamp(toNumber(colorScale, 1), 0.6, 1.6) +
        Math.abs(dl) * 0.82 +
        Math.abs(dc) * 0.28 +
        Math.sqrt(dsx * dsx + dsy * dsy) * Math.max(0, toNumber(spatialWeight, 0));
}

function getLevelAssistColorCost(fields, profile, index) {
    const dr = fields.r[index] - profile.r;
    const dg = fields.g[index] - profile.g;
    const db = fields.b[index] - profile.b;
    const dl = fields.luma[index] - profile.luma;
    const dc = fields.chroma[index] - profile.chroma;
    return Math.sqrt(dr * dr + dg * dg + db * db) * 0.72 + Math.abs(dl) * 0.92 + Math.abs(dc) * 0.28;
}

function classifyLevelAssistPixels(fields, profiles, sensitivity) {
    const total = fields.total;
    const assignment = new Int16Array(total);
    const confidence = new Float32Array(total);
    const sampleCount = Math.max(1, profiles.length);
    const spatialWeight = sampleCount > 5 ? 0.018 : 0.026;
    const colorScale = clamp(1.18 - (toNumber(sensitivity, 1.8) - 1) * 0.08, 0.86, 1.18);
    for (let y = 0; y < fields.height; y += 1) {
        const ny = fields.height <= 1 ? 0 : y / (fields.height - 1);
        for (let x = 0; x < fields.width; x += 1) {
            const index = y * fields.width + x;
            const nx = fields.width <= 1 ? 0 : x / (fields.width - 1);
            let bestProfile = 0;
            let bestCost = Infinity;
            for (let profileIndex = 0; profileIndex < profiles.length; profileIndex += 1) {
                const profile = profiles[profileIndex];
                const cost = getLevelAssistProfileCost(fields, profile, index, nx, ny, spatialWeight, colorScale);
                if (cost < bestCost) {
                    bestCost = cost;
                    bestProfile = profile.index;
                }
            }
            assignment[index] = bestProfile;
            confidence[index] = clamp(1 - bestCost / 0.72, 0.08, 0.98);
        }
    }
    profiles.forEach((profile) => {
        (Array.isArray(profile.seedPixels) ? profile.seedPixels : []).forEach((pixel) => {
            assignment[pixel] = profile.index;
            confidence[pixel] = 0.98;
        });
    });
    return { assignment, confidence };
}

function canCrossLevelAssistEdge(fields, a, b, sensitivity) {
    const edge = Math.max(fields.edge[a] || 0, fields.edge[b] || 0);
    const lumaDelta = Math.abs((fields.luma[a] || 0) - (fields.luma[b] || 0));
    const chromaDelta = Math.abs((fields.chroma[a] || 0) - (fields.chroma[b] || 0));
    const barrier = edge * 0.78 + Math.min(1, lumaDelta * 6.2 + chromaDelta * 3.4) * 0.28;
    const threshold = clamp(0.88 - (toNumber(sensitivity, 1.8) - 1) * 0.045, 0.7, 0.9);
    return barrier < threshold;
}

function buildLevelAssistAreaFromPixels(fields, pixels, mark, levelIndex, profiles, message, confidenceBias, source) {
    const width = fields.width;
    const height = fields.height;
    const total = fields.total;
    const maxPoints = clamp(Math.round(toNumber(message && message.maxPointsPerArea, 64)), 16, 96);
    if (!Array.isArray(pixels) || pixels.length < 3) return null;
    const pixelBox = pixelBounds(pixels, width);
    const boxWidth = Math.max(1, pixelBox.maxX - pixelBox.minX + 1);
    const boxHeight = Math.max(1, pixelBox.maxY - pixelBox.minY + 1);
    const fillRatio = pixels.length / Math.max(1, boxWidth * boxHeight);
    if (fillRatio < 0.08 || pixels.length > total * 0.72) return null;
    let sumX = 0;
    let sumY = 0;
    let sumConfidence = 0;
    let sumEdge = 0;
    const profile = getLevelAssistProfileByIndex(profiles, levelIndex) || profiles[profiles.length - 1];
    pixels.forEach((pixel) => {
        sumX += pixel % width;
        sumY += Math.floor(pixel / width);
        sumConfidence += clamp(1 - getLevelAssistColorCost(fields, profile, pixel) / 0.72, 0.08, 0.98);
        sumEdge += fields.edge[pixel] || 0;
    });
    let polygon = buildPolygonFromComponent(pixels, mark, width, height, maxPoints);
    const snapStartedAt = nowMs();
    let edgeSnapCount = 0;
    if (polygon.length >= 3) {
        const snapped = snapPolygonToFeatureEdges(polygon, fields.imageFeatures, width, height, expandNormalizedBounds(polygonBounds(polygon), 0.006), 5);
        polygon = simplifyClosedPolygon(snapped.points, maxPoints).map((point) => ({ x: roundNorm(point.x), y: roundNorm(point.y) }));
        edgeSnapCount = Math.max(0, Math.round(toNumber(snapped.snapCount, 0)));
    }
    const area = polygonArea(polygon);
    if (polygon.length < 3 || area < 0.00008 || area > 0.72) return null;
    const altitudeM = getLevelAssistProfileAltitudeM(profile || { index: levelIndex }, profiles, message);
    const meanConfidence = sumConfidence / Math.max(1, pixels.length);
    const meanEdge = sumEdge / Math.max(1, pixels.length);
    return {
        points: polygon,
        altitudeM,
        label: 'AI Level L' + levelIndex + ' ' + formatSignedMeters(altitudeM),
        confidence: Math.round(clamp(meanConfidence * 0.78 + fillRatio * 0.14 + Math.min(0.08, meanEdge * 0.12) + toNumber(confidenceBias, 0), 0.12, 0.96) * 100) / 100,
        centroid: {
            x: roundNorm((sumX / pixels.length) / width),
            y: roundNorm((sumY / pixels.length) / height)
        },
        source: source || 'level-assist-sample',
        featureLabel: 'level',
        levelIndex,
        score: Math.round(meanConfidence * 1000) / 1000,
        pixelCount: pixels.length,
        edgeSnapCount,
        edgeSnapMs: Math.round(nowMs() - snapStartedAt)
    };
}

function buildLevelAssistSeedFallbackArea(fields, profile, profiles, message) {
    if (!profile || profile.index <= 0) return null;
    const width = fields.width;
    const height = fields.height;
    const total = fields.total;
    const sensitivity = sanitizeAiHeightSensitivity(message && message.sensitivity);
    const minPixels = Math.max(10, Math.round(total * clamp(0.00026 - (sensitivity - 1) * 0.00004, 0.00008, 0.00026)));
    const maxPixels = Math.max(minPixels, Math.round(total * 0.38));
    const threshold = clamp(0.24 + (sensitivity - 1) * 0.045, 0.24, 0.42);
    const visited = new Uint8Array(total);
    const mark = new Uint8Array(total);
    const queue = new Int32Array(total);
    const pixels = [];
    let head = 0;
    let tail = 0;
    (Array.isArray(profile.seedPixels) ? profile.seedPixels : []).forEach((seed) => {
        if (seed < 0 || seed >= total || visited[seed]) return;
        visited[seed] = 1;
        queue[tail] = seed;
        tail += 1;
    });
    while (head < tail && pixels.length < maxPixels) {
        const current = queue[head];
        head += 1;
        const cost = getLevelAssistColorCost(fields, profile, current);
        if (cost > threshold && pixels.length >= minPixels) continue;
        pixels.push(current);
        mark[current] = 1;
        const x = current % width;
        const y = Math.floor(current / width);
        const neighbors = [
            x > 0 ? current - 1 : -1,
            x < width - 1 ? current + 1 : -1,
            y > 0 ? current - width : -1,
            y < height - 1 ? current + width : -1
        ];
        neighbors.forEach((neighbor) => {
            if (neighbor < 0 || visited[neighbor]) return;
            if (!canCrossLevelAssistEdge(fields, current, neighbor, sensitivity)) return;
            const neighborCost = getLevelAssistColorCost(fields, profile, neighbor);
            if (neighborCost > threshold) return;
            visited[neighbor] = 1;
            queue[tail] = neighbor;
            tail += 1;
        });
    }
    if (pixels.length < minPixels) return null;
    const area = buildLevelAssistAreaFromPixels(fields, pixels, mark, profile.index, profiles, message, -0.12, 'level-assist-seed-fallback');
    return area;
}

function orderLevelAssistAreasByLevel(areas, profiles, maxAreas) {
    const grouped = new Map();
    (Array.isArray(areas) ? areas : []).forEach((area) => {
        const level = Math.max(1, Math.round(toNumber(area && area.levelIndex, 1)));
        if (!grouped.has(level)) grouped.set(level, []);
        grouped.get(level).push(area);
    });
    grouped.forEach((list) => {
        list.sort((a, b) => {
            if (b.confidence !== a.confidence) return b.confidence - a.confidence;
            return b.pixelCount - a.pixelCount;
        });
    });
    const ordered = [];
    for (let level = 1; level < Math.max(2, profiles.length); level += 1) {
        const list = grouped.get(level) || [];
        if (list.length) ordered.push(list.shift());
    }
    let added = true;
    while (ordered.length < maxAreas && added) {
        added = false;
        for (let level = 1; level < Math.max(2, profiles.length) && ordered.length < maxAreas; level += 1) {
            const list = grouped.get(level) || [];
            if (list.length) {
                ordered.push(list.shift());
                added = true;
            }
        }
    }
    return ordered.slice(0, maxAreas);
}

function collectLevelAssistAreas(fields, classified, profiles, message) {
    const width = fields.width;
    const height = fields.height;
    const total = fields.total;
    const maxAreas = clamp(Math.round(toNumber(message && message.maxAreas, 72)), 1, 96);
    const maxPoints = clamp(Math.round(toNumber(message && message.maxPointsPerArea, 64)), 16, 96);
    const sensitivity = sanitizeAiHeightSensitivity(message && message.sensitivity);
    const groundHeightM = toNumber(message && message.groundHeightM, 0);
    const maxHeightM = Math.max(0, toNumber(message && message.maxHeightM, 12));
    const visited = new Uint8Array(total);
    const mark = new Uint8Array(total);
    const queue = new Int32Array(total);
    const areas = [];
    let componentCount = 0;
    let rejectedSmall = 0;
    const minPixels = Math.max(10, Math.round(total * clamp(0.00034 - (sensitivity - 1) * 0.00006, 0.0001, 0.00034)));
    const profileCount = Math.max(2, profiles.length);
    for (let start = 0; start < total; start += 1) {
        if (visited[start]) continue;
        const levelIndex = classified.assignment[start];
        visited[start] = 1;
        if (levelIndex <= 0) continue;
        let head = 0;
        let tail = 0;
        let sumX = 0;
        let sumY = 0;
        let sumConfidence = 0;
        let sumEdge = 0;
        const pixels = [];
        queue[tail] = start;
        tail += 1;
        while (head < tail) {
            const current = queue[head];
            head += 1;
            if (classified.assignment[current] !== levelIndex) continue;
            pixels.push(current);
            mark[current] = 1;
            const x = current % width;
            const y = Math.floor(current / width);
            sumX += x;
            sumY += y;
            sumConfidence += classified.confidence[current] || 0;
            sumEdge += fields.edge[current] || 0;
            const neighbors = [
                x > 0 ? current - 1 : -1,
                x < width - 1 ? current + 1 : -1,
                y > 0 ? current - width : -1,
                y < height - 1 ? current + width : -1
            ];
            neighbors.forEach((neighbor) => {
                if (neighbor < 0 || visited[neighbor] || classified.assignment[neighbor] !== levelIndex) return;
                if (!canCrossLevelAssistEdge(fields, current, neighbor, sensitivity)) return;
                visited[neighbor] = 1;
                queue[tail] = neighbor;
                tail += 1;
            });
        }
        componentCount += 1;
        if (pixels.length < minPixels) {
            rejectedSmall += 1;
            pixels.forEach((pixel) => { mark[pixel] = 0; });
            continue;
        }
        const area = buildLevelAssistAreaFromPixels(fields, pixels, mark, levelIndex, profiles, message, 0, 'level-assist-sample');
        if (area) areas.push(area);
        pixels.forEach((pixel) => { mark[pixel] = 0; });
    }
    let seedFallbackAccepted = 0;
    for (let profileIndex = 1; profileIndex < profiles.length; profileIndex += 1) {
        const profile = profiles[profileIndex];
        const hasLevel = areas.some((area) => Math.round(toNumber(area && area.levelIndex, -1)) === profile.index);
        if (hasLevel) continue;
        const fallback = buildLevelAssistSeedFallbackArea(fields, profile, profiles, message);
        if (fallback && !isDuplicateArea(fallback, areas)) {
            areas.push(fallback);
            seedFallbackAccepted += 1;
        }
    }
    const orderedAreas = orderLevelAssistAreasByLevel(areas, profiles, maxAreas);
    const levelsAccepted = [];
    orderedAreas.forEach((area) => {
        const level = Math.max(1, Math.round(toNumber(area && area.levelIndex, 1)));
        if (levelsAccepted.indexOf(level) === -1) levelsAccepted.push(level);
    });
    return {
        areas: orderedAreas,
        componentCount,
        rejectedSmall,
        seedFallbackAccepted,
        levelsAccepted
    };
}

async function generateLevelAssistHeightDraft(message) {
    const startedAt = nowMs();
    const requestId = String(message.requestId || '');
    postProgress(requestId, 'Preparing sample-based level assist');
    const pixels = await readInputPixels(message);
    const pixelReadAt = nowMs();
    const samples = normalizeLevelAssistSamples(message && message.levelAssist, message && message.sourceRegion);
    if (samples.length < 2) throw new Error('LEVEL_ASSIST_NEEDS_TWO_SAMPLES');
    const colorStartedAt = nowMs();
    const fields = buildLevelAssistFields(pixels);
    const profiles = buildLevelAssistProfiles(samples, fields);
    const classified = classifyLevelAssistPixels(fields, profiles, sanitizeAiHeightSensitivity(message && message.sensitivity));
    const colorFinishedAt = nowMs();
    postProgress(requestId, 'Tracing sample-based level areas');
    const contourStartedAt = nowMs();
    const collected = collectLevelAssistAreas(fields, classified, profiles, message);
    const contourFinishedAt = nowMs();
    const finishedAt = nowMs();
    return {
        backend: 'browser-local-level-assist-v1',
        model: 'sample-color-edge-level-assist-v1',
        width: fields.width,
        height: fields.height,
        heightAreas: collected.areas,
        timings: {
            totalMs: Math.round(finishedAt - startedAt),
            readPixelsMs: Math.round(pixelReadAt - startedAt),
            colorClassMs: Math.round(colorFinishedAt - colorStartedAt),
            contourMs: Math.round(contourFinishedAt - contourStartedAt),
            segmentMs: Math.round(finishedAt - pixelReadAt)
        },
        diagnostics: {
            analysisMode: 'level-assist',
            analysisMaxDimension: Math.max(0, Math.round(toNumber(message && message.analysisMaxDimension, 0))),
            sensitivity: sanitizeAiHeightSensitivity(message && message.sensitivity),
            sampleCount: samples.length,
            levelCount: samples.length,
            levelsAccepted: Array.isArray(collected.levelsAccepted) ? collected.levelsAccepted.slice() : [],
            seedFallbackAccepted: Math.max(0, Math.round(toNumber(collected.seedFallbackAccepted, 0))),
            levelAltitudes: profiles.map((profile) => ({
                levelIndex: Math.max(0, Math.round(toNumber(profile && profile.index, 0))),
                altitudeM: getLevelAssistProfileAltitudeM(profile, profiles, message)
            })),
            componentCount: collected.componentCount,
            rejectedSmall: collected.rejectedSmall,
            colorClassMs: Math.round(colorFinishedAt - colorStartedAt),
            contourMs: Math.round(contourFinishedAt - contourStartedAt)
        },
        warnings: []
    };
}

async function generateAssistHeightDraft(message) {
    const startedAt = nowMs();
    const requestId = String(message.requestId || '');
    const assistMode = normalizeAssistMode(message && message.assistMode);
    const qualityMode = sanitizeQualityMode(message && message.qualityMode);
    const edgePrecision = sanitizeEdgePrecision(message && message.edgePrecision);
    const sensitivity = sanitizeAiHeightSensitivity(message && message.sensitivity);
    const sourceRegion = sanitizeNormalizedRegion(message && message.sourceRegion);
    postProgress(requestId, assistMode === 'refine-selected' ? 'Preparing selected edge refine crop' : 'Preparing assisted feature crop');
    const pixels = await readInputPixels(message);
    const pixelReadAt = nowMs();
    const rawInputUsed = shouldUseRawDepthInput(message, qualityMode);
    const modelPixels = rawInputUsed ? pixels : buildShadowNeutralizedPixels(pixels);
    const imageUrl = await pixelsToObjectUrl(modelPixels);
    try {
        let depthLoaded = { backend: '', modelId: '' };
        let extracted = null;
        let depthDebug = null;
        let depthFallbackChain = [];
        let modelStartedAt = 0;
        let modelFinishedAt = 0;
        const depthWarnings = [];
        try {
            modelStartedAt = nowMs();
            postProgress(requestId, 'Running local depth ranking for assist');
            const depthRun = await runDepthEstimatorWithFallback(imageUrl, qualityMode, requestId);
            depthLoaded = depthRun.loaded;
            depthFallbackChain = depthRun.fallbackChain || [];
            extracted = extractDepthScores(depthRun.result);
            depthDebug = buildDepthDebugPayload(message, qualityMode, pixels, extracted, depthLoaded, depthFallbackChain, rawInputUsed);
            modelFinishedAt = nowMs();
        } catch (error) {
            modelFinishedAt = nowMs();
            depthWarnings.push('Depth model unavailable for assist; image feature fallback used.');
        }
        const featureWidth = extracted ? extracted.width : pixels.width;
        const featureHeight = extracted ? extracted.height : pixels.height;
        const imageFeatures = buildImageFeatureFields(pixels, featureWidth, featureHeight);
        let terrainField = extracted
            ? suppressScoreField(blendScoreFields(
                buildDepthTerrainField(extracted.scores, extracted.width, extracted.height, Math.max(2, toNumber(message && message.sensitivity, 1.8))),
                imageFeatures.structure,
                0.16
            ), imageFeatures.shadow, 0.22)
            : suppressScoreField(blendScoreFields(imageFeatures.structure, imageFeatures.roof, 0.28), imageFeatures.shadow, 0.18);
        const perspectiveInfo = extracted ? buildPerspectiveField(extracted.scores, featureWidth, featureHeight, imageFeatures, message && message.perspectiveCalibration, {
            sourceRegion: message && message.sourceRegion,
            groundHeightM: toNumber(message && message.groundHeightM, 0),
            maxHeightM: Math.max(0, toNumber(message && message.maxHeightM, 12))
        }) : null;
        if (perspectiveInfo && perspectiveInfo.field) {
            attachPerspectiveFields(imageFeatures, perspectiveInfo);
            terrainField = suppressScoreField(
                blendScoreFields(terrainField, perspectiveInfo.field, 0.24),
                perspectiveInfo.groundMask,
                0.18
            );
        }
        const context = {
            imageFeatures,
            width: featureWidth,
            height: featureHeight,
            groundHeightM: toNumber(message && message.groundHeightM, 0),
            maxHeightM: Math.max(0, toNumber(message && message.maxHeightM, 12)),
            terrainField,
            qualityMode,
            edgePrecision,
            samPixels: modelPixels,
            perspective: perspectiveInfo
        };
        const candidate = buildAssistCandidate(message, context);
        const samWarnings = [];
        let samInfo = { areas: [], backend: '', modelId: '', edgeSnapMs: 0, snapAccepted: 0, samRejected: 0, warnings: [] };
        let samStartedAt = 0;
        let samFinishedAt = 0;
        if (candidate) {
            try {
                samStartedAt = nowMs();
                postProgress(requestId, edgePrecision === 'sam2'
                    ? (assistMode === 'refine-selected' ? 'Refining selected edge with SAM2 Precision' : 'Segmenting assisted feature with SAM2 Precision')
                    : (assistMode === 'refine-selected' ? 'Refining selected edge with SlimSAM' : 'Segmenting assisted feature with SlimSAM'));
                samInfo = await refineFeatureAreasWithSam(imageUrl, [candidate], {
                    imageFeatures,
                    width: featureWidth,
                    height: featureHeight,
                    qualityMode,
                    edgePrecision,
                    samPixels: modelPixels,
                    assistMode,
                    perspective: perspectiveInfo,
                    maxAreas: 1
                }, requestId);
                samFinishedAt = nowMs();
            } catch (error) {
                samFinishedAt = nowMs();
                samWarnings.push('SlimSAM assist unavailable; local image feature fallback used.');
            }
        }
        const samAreas = (Array.isArray(samInfo.areas) ? samInfo.areas : []).map((area) => {
            return decorateAssistArea(area, candidate, assistMode, assistMode === 'refine-selected' ? 'sam-assist-refine' : 'sam-assist-feature');
        }).filter(Boolean);
        const fallbackAreas = samAreas.length ? [] : buildAssistFallbackAreas(candidate, context, assistMode, message);
        const cropAreas = mergeAreas(samAreas, fallbackAreas, 1);
        const fullAreas = cropAreas.map((area) => mapAreaFromRegionToFull(area, sourceRegion)).filter(Boolean);
        const finishedAt = nowMs();
        const cropScale = Math.round((1 / Math.max(0.0001, sourceRegion.maxX - sourceRegion.minX, sourceRegion.maxY - sourceRegion.minY)) * 100) / 100;
        return {
            backend: buildHybridBackend('', samInfo.backend, depthLoaded.backend) || 'browser-local-ai-height-assist',
            model: [samInfo.modelId, depthLoaded.modelId].filter(Boolean).join('+'),
            width: featureWidth,
            height: featureHeight,
            heightAreas: fullAreas,
            rawDepthPreview: depthDebug && depthDebug.rawDepthPreview || null,
            depthModelUsed: depthDebug && depthDebug.depthModelUsed || String(depthLoaded && depthLoaded.modelId || ''),
            depthBackendUsed: depthDebug && depthDebug.depthBackendUsed || String(depthLoaded && depthLoaded.backend || ''),
            depthFallbackChain: depthDebug && depthDebug.depthFallbackChain || normalizeDepthFallbackChain(depthFallbackChain),
            analysisSize: depthDebug && depthDebug.analysisSize || {
                inputWidth: Math.max(0, Math.round(toNumber(pixels && pixels.width, 0))),
                inputHeight: Math.max(0, Math.round(toNumber(pixels && pixels.height, 0))),
                depthWidth: featureWidth,
                depthHeight: featureHeight,
                analysisMaxDimension: Math.max(0, Math.round(toNumber(message && message.analysisMaxDimension, 0)))
            },
            timings: {
                totalMs: Math.round(finishedAt - startedAt),
                readPixelsMs: Math.round(pixelReadAt - startedAt),
                modelMs: modelStartedAt && modelFinishedAt ? Math.round(modelFinishedAt - modelStartedAt) : 0,
                detectorMs: 0,
                samMs: samStartedAt && samFinishedAt ? Math.round(samFinishedAt - samStartedAt) : 0,
                sam2Ms: Math.max(0, Math.round(toNumber(samInfo.sam2Ms, 0))),
                edgeSnapMs: Math.max(0, Math.round(toNumber(samInfo.edgeSnapMs, 0))),
                segmentMs: Math.round(finishedAt - pixelReadAt)
            },
            diagnostics: {
                assistMode,
                qualityMode,
                edgePrecision,
                sensitivity,
                analysisMaxDimension: Math.max(0, Math.round(toNumber(message && message.analysisMaxDimension, 0))),
                depthModel: String(depthLoaded && depthLoaded.modelId || ''),
                depthModelUsed: depthDebug && depthDebug.depthModelUsed || String(depthLoaded && depthLoaded.modelId || ''),
                depthBackendUsed: depthDebug && depthDebug.depthBackendUsed || String(depthLoaded && depthLoaded.backend || ''),
                depthFallbackChain: depthDebug && depthDebug.depthFallbackChain || normalizeDepthFallbackChain(depthFallbackChain),
                depthFallbackOccurred: depthDebug ? depthDebug.depthFallbackOccurred : didDepthFallbackOccur(qualityMode, depthLoaded, depthFallbackChain),
                analysisSize: depthDebug && depthDebug.analysisSize || null,
                shadowNeutralizationDisabled: rawInputUsed,
                cropScale,
                manualPromptAccepted: fullAreas.length,
                detectorCandidates: 0,
                samAccepted: samAreas.length,
                samRejected: Math.max(0, toNumber(samInfo.samRejected, candidate ? 1 : 0)),
                sam2Ms: Math.max(0, Math.round(toNumber(samInfo.sam2Ms, 0))),
                sam2Accepted: Math.max(0, Math.round(toNumber(samInfo.sam2Accepted, 0))),
                sam2Rejected: Math.max(0, Math.round(toNumber(samInfo.sam2Rejected, 0))),
                sam2FallbackReason: String(samInfo.sam2FallbackReason || ''),
                fallbackAccepted: fallbackAreas.length,
                edgeGraphAccepted: fallbackAreas.length,
                suppressedGround: 0,
                edgeSnapMs: Math.max(0, Math.round(toNumber(samInfo.edgeSnapMs, 0))),
                snapAccepted: Math.max(0, Math.round(toNumber(samInfo.snapAccepted, 0))),
                perspectiveEnabled: !!(perspectiveInfo && perspectiveInfo.field),
                perspectiveStrength: perspectiveInfo ? Math.round(toNumber(perspectiveInfo.strength, 0) * 1000) / 1000 : 0,
                perspectiveSamples: perspectiveInfo ? Math.max(0, Math.round(toNumber(perspectiveInfo.sampleCount, 0))) : 0
            },
            warnings: depthWarnings
                .concat(samWarnings)
                .concat(Array.isArray(samInfo.warnings) ? samInfo.warnings : [])
        };
    } finally {
        try {
            URL.revokeObjectURL(imageUrl);
        } catch (error) {
        }
    }
}

async function generateHeightDraft(message) {
    const startedAt = nowMs();
    const requestId = String(message.requestId || '');
    const analysisMode = normalizeAnalysisMode(message && message.analysisMode);
    if (analysisMode === 'level-assist') return generateLevelAssistHeightDraft(message);
    if (message && message.semanticHeightmapProposal && message.rawDepthMap) {
        postProgress(requestId, 'Identifying terrain with semantic AI');
        return generateSemanticHeightmapProposal(message);
    }
    if (message && message.deepHeightmapProposal && message.rawDepthMap) {
        postProgress(requestId, 'Running Deep AI heightmap proposal from cached depth');
        return generateDeepHeightmapProposal(message);
    }
    if (message && message.terrainFusion && message.rawDepthMap) {
        postProgress(requestId, 'Running AI Terrain Fusion from cached depth');
        return generateTerrainFusionSuggestions(message);
    }
    if (message && (message.depthTerrain || message.depthIslands) && message.rawDepthMap) {
        postProgress(requestId, 'Rebuilding terrain height areas from cached depth');
        return generateDepthIslandDraftFromRawMap(message, startedAt);
    }
    const qualityMode = sanitizeQualityMode(message && message.qualityMode);
    const edgePrecision = sanitizeEdgePrecision(message && message.edgePrecision);
    const assistMode = normalizeAssistMode(message && message.assistMode);
    if (assistMode) return generateAssistHeightDraft(message);
    postProgress(requestId, 'Preparing image for ' + getQualityName(qualityMode) + ' feature model');
    const pixels = await readInputPixels(message);
    const pixelReadAt = nowMs();
    const rawInputUsed = shouldUseRawDepthInput(message, qualityMode);
    const modelPixels = rawInputUsed ? pixels : buildShadowNeutralizedPixels(pixels);
    const imageUrl = await pixelsToObjectUrl(modelPixels);
    try {
        postProgress(requestId, isLargeDepthQualityMode(qualityMode) ? 'Running ' + getQualityName(qualityMode) + ' depth model in browser' : 'Running depth model in browser');
        const modelStartedAt = nowMs();
        const depthRun = await runDepthEstimatorWithFallback(imageUrl, qualityMode, requestId);
        const loaded = depthRun.loaded;
        const result = depthRun.result;
        const modelFinishedAt = nowMs();
        postProgress(requestId, message && message.depthMapOnly ? 'Preparing raw depth map' : 'Extracting height areas from depth map');
        const extracted = extractDepthScores(result);
        const depthDebug = buildDepthDebugPayload(message, qualityMode, pixels, extracted, loaded, depthRun.fallbackChain || [], rawInputUsed);
        const sensitivity = sanitizeAiHeightSensitivity(message.sensitivity);
        const maxAreas = clamp(Math.round(toNumber(message.maxAreas, (qualityMode === 'ultra' || qualityMode === 'faithful') ? 72 : qualityMode === 'large' ? 48 : 24)), 1, (qualityMode === 'ultra' || qualityMode === 'faithful') ? 96 : qualityMode === 'large' ? 64 : 48);
        if (isFaithfulDepthMode(qualityMode)) {
            if (message && message.depthMapOnly) {
                const finishedAt = nowMs();
                return {
                    backend: [loaded.backend, 'faithful-depth-raw'].filter(Boolean).join('-'),
                    model: String(loaded && loaded.modelId || ''),
                    width: extracted.width,
                    height: extracted.height,
                    heightAreas: [],
                    rawDepthPreview: depthDebug.rawDepthPreview,
                    rawDepthMap: buildRawDepthMap(extracted),
                    depthModelUsed: depthDebug.depthModelUsed,
                    depthBackendUsed: depthDebug.depthBackendUsed,
                    depthFallbackChain: depthDebug.depthFallbackChain,
                    analysisSize: depthDebug.analysisSize,
                    timings: {
                        totalMs: Math.round(finishedAt - startedAt),
                        readPixelsMs: Math.round(pixelReadAt - startedAt),
                        modelMs: Math.round(modelFinishedAt - modelStartedAt),
                        segmentMs: 0
                    },
                    diagnostics: {
                        qualityMode,
                        edgePrecision,
                        depthMapOnly: true,
                        faithfulDepthExtractor: 'raw-depth-only',
                        analysisMaxDimension: Math.max(0, Math.round(toNumber(message && message.analysisMaxDimension, 0))),
                        depthModel: String(loaded && loaded.modelId || ''),
                        depthModelUsed: depthDebug.depthModelUsed,
                        depthBackendUsed: depthDebug.depthBackendUsed,
                        depthFallbackChain: depthDebug.depthFallbackChain,
                        depthFallbackOccurred: depthDebug.depthFallbackOccurred,
                        analysisSize: depthDebug.analysisSize,
                        shadowNeutralizationDisabled: rawInputUsed
                    }
                };
            }
            postProgress(requestId, 'Extracting Faithful Depth terrain height areas');
            const islandResult = buildDepthIslandResult(extracted, Object.assign({}, message || {}, {
                sensitivity,
                maxAreas,
                maxPointsPerArea: Math.max(64, Math.round(toNumber(message.maxPointsPerArea, 72)))
            }), {
                startedAt,
                backend: [loaded.backend, 'faithful-depth-terrain'].filter(Boolean).join('-'),
                model: String(loaded && loaded.modelId || ''),
                rawDepthMap: buildRawDepthMap(extracted),
                depthModelUsed: depthDebug.depthModelUsed,
                depthBackendUsed: depthDebug.depthBackendUsed,
                depthFallbackChain: depthDebug.depthFallbackChain,
                depthFallbackOccurred: depthDebug.depthFallbackOccurred,
                analysisSize: depthDebug.analysisSize,
                readPixelsMs: Math.round(pixelReadAt - startedAt),
                modelMs: Math.round(modelFinishedAt - modelStartedAt)
            });
            islandResult.rawDepthPreview = depthDebug.rawDepthPreview;
            return islandResult;
        }
        const peakOptions = Object.assign({}, message || {}, { maxAreas: Math.ceil(maxAreas * 0.58) });
        const basinOptions = Object.assign({}, message || {}, { maxAreas: Math.ceil(maxAreas * 0.22) });
        const bandOptions = Object.assign({}, message || {}, { maxAreas: Math.ceil(maxAreas * 0.25) });
        const imageFeatures = buildImageFeatureFields(pixels, extracted.width, extracted.height);
        const shadowMask = imageFeatures.shadow;
        const roadMask = imageFeatures.road;
        const roofSemanticOptions = Object.assign({}, message || {}, {
            maxAreas: Math.max(8, Math.ceil(maxAreas * 0.68)),
            maxAreasCap: qualityMode === 'ultra' ? 48 : 24,
            maxPointsPerArea: Math.min(48, Math.max(16, Math.round(toNumber(message.maxPointsPerArea, 56)))),
            excludeMask: combineMaskFields(shadowMask, roadMask, 0.38)
        });
        let terrainField = suppressScoreField(blendScoreFields(
            buildDepthTerrainField(extracted.scores, extracted.width, extracted.height, sensitivity),
            imageFeatures.structure,
            0.13
        ), shadowMask, 0.22);
        const perspectiveInfo = buildPerspectiveField(extracted.scores, extracted.width, extracted.height, imageFeatures, message && message.perspectiveCalibration, {
            sourceRegion: message && message.sourceRegion,
            groundHeightM: toNumber(message.groundHeightM, 0),
            maxHeightM: Math.max(0, toNumber(message.maxHeightM, 12))
        });
        if (perspectiveInfo && perspectiveInfo.field) {
            attachPerspectiveFields(imageFeatures, perspectiveInfo);
            roofSemanticOptions.excludeMask = combineMaskFields(roofSemanticOptions.excludeMask, perspectiveInfo.groundMask, 0.72);
            terrainField = suppressScoreField(
                blendScoreFields(terrainField, perspectiveInfo.field, 0.28),
                perspectiveInfo.groundMask,
                0.22
            );
        }
        const invertedField = suppressScoreField(blendScoreFields(
            buildDepthTerrainField(invertScores(extracted.scores), extracted.width, extracted.height, sensitivity),
            imageFeatures.structure,
            0.08
        ), shadowMask, 0.46);
        const minBasinPixels = Math.max(24, Math.round(extracted.width * extracted.height * 0.002));
        const roofSemanticAreas = collectSemanticAreas(imageFeatures.roof, extracted.width, extracted.height, roofSemanticOptions, 'AI Map Roof', 'map-roof-semantic').map((area) => {
            return Object.assign({ featureLabel: 'roof' }, area);
        });
        const detectorWarnings = [];
        let detectorInfo = {
            areas: [],
            backend: '',
            modelId: '',
            detectorCandidates: 0,
            suppressedGround: 0,
            tileCount: 0,
            tileFailures: 0,
            warnings: []
        };
        let detectorStartedAt = 0;
        let detectorFinishedAt = 0;
        try {
            detectorStartedAt = nowMs();
            postProgress(requestId, 'Detecting elevated map features');
            detectorInfo = await detectElevatedFeatureAreas(modelPixels, imageUrl, {
                imageFeatures,
                width: extracted.width,
                height: extracted.height,
                groundHeightM: toNumber(message.groundHeightM, 0),
                maxHeightM: Math.max(0, toNumber(message.maxHeightM, 12)),
                depthScores: extracted.scores,
                terrainField,
                perspective: perspectiveInfo,
                maxAreas: Math.max(16, Math.ceil(maxAreas * (qualityMode === 'ultra' ? 1.9 : qualityMode === 'large' ? 1.55 : 1.35))),
                qualityMode
            }, requestId);
            detectorFinishedAt = nowMs();
            if (!detectorInfo.areas.length) {
                detectorWarnings.push('Feature detector found no accepted elevated candidates; map feature fallback used.');
            }
        } catch (detectorError) {
            detectorFinishedAt = nowMs();
            detectorWarnings.push('Feature detector unavailable; map feature fallback used.');
        }
        const directPeakAreas = collectPeakAreas(terrainField, extracted.width, extracted.height, peakOptions, 'AI Depth Peak', 'depth-model-peak');
        const invertedPeakAreas = collectPeakAreas(invertedField, extracted.width, extracted.height, basinOptions, 'AI Depth Basin', 'depth-model-basin').filter((area) => {
            return Math.max(0, toNumber(area && area.pixelCount, 0)) >= minBasinPixels;
        }).map((area) => {
            return Object.assign({}, area, {
                confidence: Math.round(Math.min(0.62, clamp(toNumber(area.confidence, 0.4), 0, 1) * 0.72) * 100) / 100
            });
        });
        const directBandAreas = collectAreas(terrainField, extracted.width, extracted.height, bandOptions);
        const invertedBandAreas = collectAreas(invertedField, extracted.width, extracted.height, bandOptions).map((area) => {
            return Object.assign({}, area, {
                label: String(area.label || '').replace(/^AI Depth /, 'AI Depth Basin '),
                source: 'depth-model-basin',
                confidence: Math.round(Math.min(0.58, clamp(toNumber(area.confidence, 0.35), 0, 1) * 0.68) * 100) / 100
            });
        }).filter((area) => {
            return Math.max(0, toNumber(area && area.pixelCount, 0)) >= minBasinPixels;
        });
        const recallFeatureAreas = buildUltraRecallFeatureAreas({
            imageFeatures,
            width: extracted.width,
            height: extracted.height,
            terrainField,
            qualityMode,
            perspective: perspectiveInfo
        }, Object.assign({}, message || {}, {
            maxAreas: Math.max(12, Math.ceil(maxAreas * 0.72)),
            maxPointsPerArea: Math.min(40, Math.max(16, Math.round(toNumber(message.maxPointsPerArea, 56))))
        }));
        const featureCandidateLimit = Math.max(12, Math.ceil(maxAreas * (qualityMode === 'ultra' ? 1.75 : 1.35)));
        const featureCandidates = expandFeatureCandidatesForRecall(
            detectorInfo.areas.concat(roofSemanticAreas).concat(recallFeatureAreas),
            {
                imageFeatures,
                width: extracted.width,
                height: extracted.height,
                qualityMode,
                perspective: perspectiveInfo
            },
            featureCandidateLimit
        );
        const featureFallbackAreas = buildFeatureFallbackAreas(featureCandidates, {
            imageFeatures,
            width: extracted.width,
            height: extracted.height,
            perspective: perspectiveInfo
        });
        const samWarnings = [];
        let samInfo = { areas: [], backend: '', modelId: '', edgeSnapMs: 0, snapAccepted: 0, samRejected: 0, warnings: [] };
        let samStartedAt = 0;
        let samFinishedAt = 0;
        if (featureCandidates.length) {
            samStartedAt = nowMs();
            try {
                postProgress(requestId, edgePrecision === 'sam2' ? 'Refining feature edges with SAM2 Precision' : 'Refining feature edges with SlimSAM');
                samInfo = await refineFeatureAreasWithSam(imageUrl, featureCandidates, {
                    imageFeatures,
                    width: extracted.width,
                    height: extracted.height,
                    qualityMode,
                    edgePrecision,
                    samPixels: modelPixels,
                    perspective: perspectiveInfo,
                    maxAreas: Math.max(12, Math.ceil(maxAreas * (qualityMode === 'ultra' ? 1.15 : 0.95)))
                }, requestId);
                if (samInfo.backend && !samInfo.areas.length) {
                    samWarnings.push((edgePrecision === 'sam2' ? 'SAM2 Precision/SlimSAM' : 'SlimSAM') + ' did not produce accepted feature masks; feature fallback used.');
                }
            } catch (samError) {
                samWarnings.push((edgePrecision === 'sam2' ? 'SAM2 Precision/SlimSAM' : 'SlimSAM') + ' feature segmentation unavailable; feature fallback used.');
            }
            samFinishedAt = nowMs();
        }
        const featureAreas = mergeAreas(samInfo.areas, featureFallbackAreas, Math.max(8, Math.ceil(maxAreas * 0.95)));
        const areas = mergeAreas(featureAreas.concat(directPeakAreas).concat(invertedPeakAreas), directBandAreas.concat(invertedBandAreas), maxAreas);
        if (isFaithfulDepthMode(qualityMode)) {
            areas.forEach((area) => {
                area.label = 'Faithful ' + String(area && area.label || 'AI Depth').replace(/^Faithful\s+/i, '');
                area.source = 'faithful-depth-' + String(area && area.source || 'model');
            });
        }
        const finishedAt = nowMs();
        return {
            backend: buildHybridBackend(detectorInfo.backend, samInfo.backend, loaded.backend),
            model: [detectorInfo.modelId, samInfo.modelId, loaded.modelId].filter(Boolean).join('+'),
            width: extracted.width,
            height: extracted.height,
            heightAreas: areas,
            rawDepthPreview: depthDebug.rawDepthPreview,
            depthModelUsed: depthDebug.depthModelUsed,
            depthBackendUsed: depthDebug.depthBackendUsed,
            depthFallbackChain: depthDebug.depthFallbackChain,
            analysisSize: depthDebug.analysisSize,
            timings: {
                totalMs: Math.round(finishedAt - startedAt),
                readPixelsMs: Math.round(pixelReadAt - startedAt),
                modelMs: Math.round(modelFinishedAt - modelStartedAt),
                detectorMs: detectorStartedAt && detectorFinishedAt ? Math.round(detectorFinishedAt - detectorStartedAt) : 0,
                samMs: samStartedAt && samFinishedAt ? Math.round(samFinishedAt - samStartedAt) : 0,
                sam2Ms: Math.max(0, Math.round(toNumber(samInfo.sam2Ms, 0))),
                edgeSnapMs: Math.max(0, Math.round(toNumber(samInfo.edgeSnapMs, 0))),
                segmentMs: Math.round(finishedAt - modelFinishedAt)
            },
            diagnostics: {
                qualityMode,
                edgePrecision,
                analysisMaxDimension: Math.max(0, Math.round(toNumber(message && message.analysisMaxDimension, 0))),
                depthModel: String(loaded && loaded.modelId || ''),
                depthModelUsed: depthDebug.depthModelUsed,
                depthBackendUsed: depthDebug.depthBackendUsed,
                depthFallbackChain: depthDebug.depthFallbackChain,
                depthFallbackOccurred: depthDebug.depthFallbackOccurred,
                analysisSize: depthDebug.analysisSize,
                shadowNeutralizationDisabled: rawInputUsed,
                tileCount: Math.max(0, toNumber(detectorInfo.tileCount, 0)),
                recallCandidates: featureCandidates.length,
                detectorCandidates: Math.max(0, toNumber(detectorInfo.detectorCandidates, 0)),
                detectorAccepted: Array.isArray(detectorInfo.areas) ? detectorInfo.areas.length : 0,
                samAccepted: Array.isArray(samInfo.areas) ? samInfo.areas.length : 0,
                samRejected: Math.max(0, toNumber(samInfo.samRejected, featureCandidates.length - (Array.isArray(samInfo.areas) ? samInfo.areas.length : 0))),
                sam2Ms: Math.max(0, Math.round(toNumber(samInfo.sam2Ms, 0))),
                sam2Accepted: Math.max(0, Math.round(toNumber(samInfo.sam2Accepted, 0))),
                sam2Rejected: Math.max(0, Math.round(toNumber(samInfo.sam2Rejected, 0))),
                sam2FallbackReason: String(samInfo.sam2FallbackReason || ''),
                fallbackAccepted: featureFallbackAreas.length,
                edgeGraphAccepted: featureFallbackAreas.length,
                suppressedGround: Math.max(0, toNumber(detectorInfo.suppressedGround, 0)),
                detectorTileFailures: Math.max(0, toNumber(detectorInfo.tileFailures, 0)),
                edgeSnapMs: Math.max(0, Math.round(toNumber(samInfo.edgeSnapMs, 0))),
                snapAccepted: Math.max(0, Math.round(toNumber(samInfo.snapAccepted, 0))),
                perspectiveEnabled: !!(perspectiveInfo && perspectiveInfo.field),
                perspectiveStrength: perspectiveInfo ? Math.round(toNumber(perspectiveInfo.strength, 0) * 1000) / 1000 : 0,
                perspectiveSamples: perspectiveInfo ? Math.max(0, Math.round(toNumber(perspectiveInfo.sampleCount, 0))) : 0
            },
            warnings: detectorWarnings
                .concat(Array.isArray(detectorInfo.warnings) ? detectorInfo.warnings : [])
                .concat(samWarnings)
                .concat(Array.isArray(samInfo.warnings) ? samInfo.warnings : [])
        };
    } finally {
        try {
            URL.revokeObjectURL(imageUrl);
        } catch (error) {
        }
    }
}

self.onmessage = function (event) {
    const message = event && event.data || {};
    if (String(message.type || '') !== 'generate-height-draft') return;
    const requestId = String(message.requestId || '');
    generateHeightDraft(message).then((result) => {
        self.postMessage({
            type: 'height-draft-result',
            requestId,
            result
        });
    }).catch((error) => {
        depthEstimatorPromise = null;
        depthEstimatorKey = '';
        self.postMessage({
            type: 'height-draft-error',
            requestId,
            error: String(error && error.message || error || 'HEIGHT_DEPTH_MODEL_FAILED')
        });
    });
};
