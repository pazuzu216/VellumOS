(function (root) {
    'use strict';

    if (root && root.vellumGraphics && typeof root.vellumGraphics.createRenderer === 'function') {
        if (typeof root.getGraphicsCapabilities !== 'function') {
            root.getGraphicsCapabilities = function (options) { return root.vellumGraphics.getGraphicsCapabilities(options); };
        }
        if (typeof root.createRenderer !== 'function') {
            root.createRenderer = function (options) { return root.vellumGraphics.createRenderer(options); };
        }
        return;
    }

    var MODULE_VERSION = '1.1.0';
    var VALID_BACKENDS = ['webgpu', 'webgl2', 'canvas2d'];
    var _capabilitiesPromise = null;
    var _colorParseCanvas = null;
    var _colorParseCtx = null;

    function _makeStatusEmitter(handler, backend) {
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

    function _cloneJson(value) {
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (e) {
            return value;
        }
    }

    function _ensureColorParser() {
        if (_colorParseCtx) return _colorParseCtx;
        if (!root.document || typeof root.document.createElement !== 'function') return null;
        _colorParseCanvas = root.document.createElement('canvas');
        _colorParseCanvas.width = 1;
        _colorParseCanvas.height = 1;
        _colorParseCtx = _colorParseCanvas.getContext('2d');
        return _colorParseCtx;
    }

    function _normalizeColor(input) {
        if (Array.isArray(input)) {
            return {
                rgba: [
                    Number(input[0]) || 0,
                    Number(input[1]) || 0,
                    Number(input[2]) || 0,
                    input.length > 3 ? Math.max(0, Math.min(1, Number(input[3]))) : 1
                ],
                css: 'rgba(' +
                    Math.round((Number(input[0]) || 0) * 255) + ',' +
                    Math.round((Number(input[1]) || 0) * 255) + ',' +
                    Math.round((Number(input[2]) || 0) * 255) + ',' +
                    (input.length > 3 ? Math.max(0, Math.min(1, Number(input[3]))) : 1) + ')'
            };
        }
        if (input && typeof input === 'object') {
            var alpha = typeof input.a !== 'undefined' ? input.a : 1;
            return _normalizeColor([Number(input.r) || 0, Number(input.g) || 0, Number(input.b) || 0, Math.max(0, Math.min(1, Number(alpha) || 0))]);
        }
        if (typeof input === 'string' && input.trim()) {
            var ctx = _ensureColorParser();
            if (ctx) {
                try {
                    ctx.clearRect(0, 0, 1, 1);
                    ctx.fillStyle = '#000000';
                    ctx.fillStyle = input;
                    ctx.fillRect(0, 0, 1, 1);
                    var pixel = ctx.getImageData(0, 0, 1, 1).data;
                    return {
                        rgba: [pixel[0] / 255, pixel[1] / 255, pixel[2] / 255, pixel[3] / 255],
                        css: input
                    };
                } catch (e) {
                    // ignore parse failure
                }
            }
        }
        return {
            rgba: [0.07, 0.09, 0.12, 1],
            css: 'rgba(18,23,31,1)'
        };
    }

    function _normalizeBackendPreference(preferred, fallback) {
        var list = [];
        var fallbackProvided = typeof fallback !== 'undefined';
        function push(value) {
            var key = String(value || '').trim().toLowerCase();
            if (!key || VALID_BACKENDS.indexOf(key) === -1) return;
            if (list.indexOf(key) === -1) list.push(key);
        }
        push(preferred);
        if (Array.isArray(fallback)) {
            fallback.forEach(push);
        } else if (fallback) {
            String(fallback).split(',').forEach(push);
        }
        if (!fallbackProvided) VALID_BACKENDS.forEach(push);
        if (!list.length) VALID_BACKENDS.forEach(push);
        return list;
    }

    function _detectWebGL2Support() {
        if (!root.document || typeof root.document.createElement !== 'function') return { supported: false, reason: 'Document canvas unavailable.' };
        try {
            var canvas = root.document.createElement('canvas');
            var gl = canvas.getContext('webgl2', { alpha: true, antialias: true, preserveDrawingBuffer: false });
            if (!gl) return { supported: false, reason: 'WebGL2 context unavailable.' };
            var info = {
                supported: true,
                version: String(gl.getParameter(gl.VERSION) || ''),
                vendor: String(gl.getParameter(gl.VENDOR) || ''),
                renderer: String(gl.getParameter(gl.RENDERER) || ''),
                shadingLanguageVersion: String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION) || '')
            };
            try {
                var lose = gl.getExtension('WEBGL_lose_context');
                if (lose && typeof lose.loseContext === 'function') lose.loseContext();
            } catch (e) {
                // ignore
            }
            return info;
        } catch (e2) {
            return { supported: false, reason: (e2 && e2.message) || 'WebGL2 detection failed.' };
        }
    }

    async function _detectWebGPUSupport() {
        if (!root.isSecureContext) {
            return { supported: false, reason: 'WebGPU requires a secure context.' };
        }
        if (!root.navigator || !root.navigator.gpu || typeof root.navigator.gpu.requestAdapter !== 'function') {
            return { supported: false, reason: 'navigator.gpu is unavailable.' };
        }
        try {
            var adapter = await root.navigator.gpu.requestAdapter();
            if (!adapter) return { supported: false, reason: 'No GPU adapter available.' };
            var info = {
                supported: true,
                preferredCanvasFormat: (typeof root.navigator.gpu.getPreferredCanvasFormat === 'function')
                    ? String(root.navigator.gpu.getPreferredCanvasFormat() || '')
                    : '',
                features: Array.from(adapter.features || []).sort(),
                limits: {
                    maxTextureDimension2D: Number(adapter.limits && adapter.limits.maxTextureDimension2D) || 0,
                    maxBindGroups: Number(adapter.limits && adapter.limits.maxBindGroups) || 0,
                    maxBufferSize: Number(adapter.limits && adapter.limits.maxBufferSize) || 0
                }
            };
            try {
                if (adapter.info) {
                    info.adapter = {
                        vendor: String(adapter.info.vendor || ''),
                        architecture: String(adapter.info.architecture || ''),
                        device: String(adapter.info.device || ''),
                        description: String(adapter.info.description || '')
                    };
                }
            } catch (infoErr) {
                // adapter info may be restricted
            }
            return info;
        } catch (e) {
            return { supported: false, reason: (e && e.message) || 'WebGPU adapter request failed.' };
        }
    }

    async function getGraphicsCapabilities(options) {
        var opts = options || {};
        if (_capabilitiesPromise && !opts.forceRefresh) {
            return _capabilitiesPromise.then(_cloneJson);
        }
        _capabilitiesPromise = (async function () {
            var webgpu = await _detectWebGPUSupport();
            var webgl2 = _detectWebGL2Support();
            var canvas2d = {
                supported: !!(root.document && typeof root.document.createElement === 'function')
            };
            if (!canvas2d.supported) canvas2d.reason = 'Document canvas unavailable.';
            var availableBackends = [];
            if (webgpu.supported) availableBackends.push('webgpu');
            if (webgl2.supported) availableBackends.push('webgl2');
            if (canvas2d.supported) availableBackends.push('canvas2d');
            return {
                moduleVersion: MODULE_VERSION,
                secureContext: !!root.isSecureContext,
                webgpu: webgpu,
                webgl2: webgl2,
                canvas2d: canvas2d,
                availableBackends: availableBackends,
                preferredBackend: availableBackends[0] || null,
                reason: availableBackends.length ? '' : 'No supported graphics backends are available in this context.'
            };
        })();
        return _capabilitiesPromise.then(_cloneJson);
    }

    function _resolveDevicePixelRatio(dpr) {
        var pixelRatio = Math.max(1, Number(dpr) || Number(root.devicePixelRatio) || 1);
        try {
            if (root.VellumAppLifecycle &&
                typeof root.VellumAppLifecycle.resolveDevicePixelRatio === 'function') {
                return root.VellumAppLifecycle.resolveDevicePixelRatio(pixelRatio);
            }
        } catch (e) {
            // Use the requested ratio when no host lifecycle policy is available.
        }
        return pixelRatio;
    }

    function _resolveCanvasSize(canvas, width, height, dpr) {
        var pixelRatio = _resolveDevicePixelRatio(dpr);
        var cssWidth = Math.max(1, Math.round(Number(width) || canvas.clientWidth || canvas.width || 1));
        var cssHeight = Math.max(1, Math.round(Number(height) || canvas.clientHeight || canvas.height || 1));
        var pixelWidth = Math.max(1, Math.round(cssWidth * pixelRatio));
        var pixelHeight = Math.max(1, Math.round(cssHeight * pixelRatio));
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        if (!canvas.style.width) canvas.style.width = cssWidth + 'px';
        if (!canvas.style.height) canvas.style.height = cssHeight + 'px';
        return {
            cssWidth: cssWidth,
            cssHeight: cssHeight,
            pixelWidth: pixelWidth,
            pixelHeight: pixelHeight,
            dpr: pixelRatio
        };
    }

    function _isDirectTextureSource(source) {
        if (!source) return false;
        try {
            if (root.HTMLCanvasElement && source instanceof root.HTMLCanvasElement) return true;
        } catch (e) {
            // ignore instanceof issues
        }
        try {
            if (root.HTMLImageElement && source instanceof root.HTMLImageElement) return true;
        } catch (e2) {
            // ignore instanceof issues
        }
        try {
            if (root.HTMLVideoElement && source instanceof root.HTMLVideoElement) return true;
        } catch (e3) {
            // ignore instanceof issues
        }
        try {
            if (root.OffscreenCanvas && source instanceof root.OffscreenCanvas) return true;
        } catch (e4) {
            // ignore instanceof issues
        }
        return false;
    }

    async function _normalizeTextureSource(source) {
        if (!source) throw new Error('Texture source is required.');
        if (_isDirectTextureSource(source)) {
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
        if (root.document && typeof root.document.createElement === 'function' && source && typeof source.data !== 'undefined' && typeof source.width === 'number') {
            var canvas = root.document.createElement('canvas');
            canvas.width = source.width;
            canvas.height = source.height;
            var ctx = canvas.getContext('2d');
            ctx.putImageData(source, 0, 0);
            return { image: canvas, width: canvas.width, height: canvas.height, shouldClose: false };
        }
        return {
            image: source,
            width: Number(source.width) || Number(source.videoWidth) || 1,
            height: Number(source.height) || Number(source.videoHeight) || 1,
            shouldClose: false
        };
    }

    async function _createWebGpuRenderer(canvas, options, capabilities) {
        if (!root.navigator || !root.navigator.gpu) throw new Error('WebGPU unavailable.');
        var context = canvas.getContext('webgpu');
        if (!context) throw new Error('GPUCanvasContext unavailable.');
        var adapter = await root.navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('No GPU adapter available.');
        var device = await adapter.requestDevice();
        var format = capabilities && capabilities.webgpu && capabilities.webgpu.preferredCanvasFormat
            ? capabilities.webgpu.preferredCanvasFormat
            : root.navigator.gpu.getPreferredCanvasFormat();
        var emitStatus = _makeStatusEmitter(options && options.onStatus, 'webgpu');
        var lastClear = _normalizeColor(options && options.clearColor);
        var destroyed = false;
        var sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
        var shaderModule = device.createShaderModule({
            code: [
                'struct VSOut {',
                '  @builtin(position) position : vec4f,',
                '  @location(0) uv : vec2f',
                '};',
                '@vertex fn vsMain(@builtin(vertex_index) index : u32) -> VSOut {',
                '  var positions = array<vec2f, 6>(',
                '    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),',
                '    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)',
                '  );',
                '  var uvs = array<vec2f, 6>(',
                '    vec2f(0.0, 1.0), vec2f(1.0, 1.0), vec2f(0.0, 0.0),',
                '    vec2f(0.0, 0.0), vec2f(1.0, 1.0), vec2f(1.0, 0.0)',
                '  );',
                '  var out : VSOut;',
                '  out.position = vec4f(positions[index], 0.0, 1.0);',
                '  out.uv = uvs[index];',
                '  return out;',
                '}',
                '@group(0) @binding(0) var uSampler : sampler;',
                '@group(0) @binding(1) var uTexture : texture_2d<f32>;',
                '@fragment fn fsMain(inData : VSOut) -> @location(0) vec4f {',
                '  return textureSample(uTexture, uSampler, inData.uv);',
                '}'
            ].join('\n')
        });
        var pipeline = device.createRenderPipeline({
            layout: 'auto',
            vertex: { module: shaderModule, entryPoint: 'vsMain' },
            fragment: {
                module: shaderModule,
                entryPoint: 'fsMain',
                targets: [{ format: format }]
            },
            primitive: { topology: 'triangle-list' }
        });

        function configure() {
            context.configure({
                device: device,
                format: format,
                alphaMode: (options && options.alphaMode) || 'premultiplied'
            });
        }

        function getCurrentView() {
            return context.getCurrentTexture().createView();
        }

        device.lost.then(function (info) {
            emitStatus('device-lost', {
                message: info && info.message ? String(info.message) : 'GPU device lost.',
                reason: info && info.reason ? String(info.reason) : ''
            });
        }).catch(function () {
            // ignore lost promise errors
        });

        configure();
        emitStatus('ready', { backend: 'webgpu', format: format });

        return {
            backend: 'webgpu',
            resize: function (width, height, dpr) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                var size = _resolveCanvasSize(canvas, width, height, dpr);
                configure();
                emitStatus('resize', size);
                return size;
            },
            clear: function (color) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                lastClear = _normalizeColor(color || lastClear);
                var encoder = device.createCommandEncoder();
                var pass = encoder.beginRenderPass({
                    colorAttachments: [{
                        view: getCurrentView(),
                        clearValue: {
                            r: lastClear.rgba[0],
                            g: lastClear.rgba[1],
                            b: lastClear.rgba[2],
                            a: lastClear.rgba[3]
                        },
                        loadOp: 'clear',
                        storeOp: 'store'
                    }]
                });
                pass.end();
                device.queue.submit([encoder.finish()]);
                return true;
            },
            renderTexture: async function (source) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                var normalized = await _normalizeTextureSource(source);
                var texture = device.createTexture({
                    size: [Math.max(1, normalized.width), Math.max(1, normalized.height), 1],
                    format: 'rgba8unorm',
                    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
                });
                device.queue.copyExternalImageToTexture(
                    { source: normalized.image },
                    { texture: texture },
                    [Math.max(1, normalized.width), Math.max(1, normalized.height)]
                );
                var bindGroup = device.createBindGroup({
                    layout: pipeline.getBindGroupLayout(0),
                    entries: [
                        { binding: 0, resource: sampler },
                        { binding: 1, resource: texture.createView() }
                    ]
                });
                var encoder = device.createCommandEncoder();
                var pass = encoder.beginRenderPass({
                    colorAttachments: [{
                        view: getCurrentView(),
                        clearValue: {
                            r: lastClear.rgba[0],
                            g: lastClear.rgba[1],
                            b: lastClear.rgba[2],
                            a: lastClear.rgba[3]
                        },
                        loadOp: 'clear',
                        storeOp: 'store'
                    }]
                });
                pass.setPipeline(pipeline);
                pass.setBindGroup(0, bindGroup);
                pass.draw(6, 1, 0, 0);
                pass.end();
                device.queue.submit([encoder.finish()]);
                if (normalized.shouldClose && normalized.image && typeof normalized.image.close === 'function') {
                    try { normalized.image.close(); } catch (closeErr) { /* ignore */ }
                }
                texture.destroy();
                return true;
            },
            submitFrame: function () {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                return true;
            },
            destroy: function () {
                destroyed = true;
                try {
                    if (typeof context.unconfigure === 'function') context.unconfigure();
                } catch (e) {
                    // ignore
                }
                emitStatus('destroyed', null);
            }
        };
    }

    function _compileWebGlShader(gl, type, source) {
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

    function _createProgram(gl) {
        var vertex = _compileWebGlShader(gl, gl.VERTEX_SHADER, [
            '#version 300 es',
            'in vec2 aPos;',
            'in vec2 aUv;',
            'out vec2 vUv;',
            'void main() {',
            '  vUv = aUv;',
            '  gl_Position = vec4(aPos, 0.0, 1.0);',
            '}'
        ].join('\n'));
        var fragment = _compileWebGlShader(gl, gl.FRAGMENT_SHADER, [
            '#version 300 es',
            'precision mediump float;',
            'in vec2 vUv;',
            'uniform sampler2D uTex;',
            'out vec4 outColor;',
            'void main() {',
            '  outColor = texture(uTex, vUv);',
            '}'
        ].join('\n'));
        var program = gl.createProgram();
        gl.attachShader(program, vertex);
        gl.attachShader(program, fragment);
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

    function _createWebGlRenderer(canvas, options) {
        var gl = canvas.getContext('webgl2', {
            alpha: (options && options.alphaMode) !== 'opaque',
            antialias: true,
            preserveDrawingBuffer: false,
            premultipliedAlpha: true
        });
        if (!gl) throw new Error('WebGL2 context unavailable.');
        var emitStatus = _makeStatusEmitter(options && options.onStatus, 'webgl2');
        var lastClear = _normalizeColor(options && options.clearColor);
        var destroyed = false;
        var program = _createProgram(gl);
        var vao = gl.createVertexArray();
        var buffer = gl.createBuffer();
        var texture = gl.createTexture();
        var positionLocation = gl.getAttribLocation(program, 'aPos');
        var uvLocation = gl.getAttribLocation(program, 'aUv');
        var vertices = new Float32Array([
            -1, -1, 0, 1,
             1, -1, 1, 1,
            -1,  1, 0, 0,
            -1,  1, 0, 0,
             1, -1, 1, 1,
             1,  1, 1, 0
        ]);

        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(positionLocation);
        gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(uvLocation);
        gl.vertexAttribPointer(uvLocation, 2, gl.FLOAT, false, 16, 8);
        gl.bindVertexArray(null);

        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D, null);

        function handleContextLost(event) {
            event.preventDefault();
            emitStatus('context-lost', { message: 'WebGL2 context lost.' });
        }
        function handleContextRestored() {
            emitStatus('context-restored', { message: 'WebGL2 context restored.' });
        }
        canvas.addEventListener('webglcontextlost', handleContextLost);
        canvas.addEventListener('webglcontextrestored', handleContextRestored);
        emitStatus('ready', { backend: 'webgl2' });

        return {
            backend: 'webgl2',
            resize: function (width, height, dpr) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                var size = _resolveCanvasSize(canvas, width, height, dpr);
                gl.viewport(0, 0, canvas.width, canvas.height);
                emitStatus('resize', size);
                return size;
            },
            clear: function (color) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                lastClear = _normalizeColor(color || lastClear);
                gl.viewport(0, 0, canvas.width, canvas.height);
                gl.clearColor(lastClear.rgba[0], lastClear.rgba[1], lastClear.rgba[2], lastClear.rgba[3]);
                gl.clear(gl.COLOR_BUFFER_BIT);
                return true;
            },
            renderTexture: async function (source) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                var normalized = await _normalizeTextureSource(source);
                gl.viewport(0, 0, canvas.width, canvas.height);
                gl.clearColor(lastClear.rgba[0], lastClear.rgba[1], lastClear.rgba[2], lastClear.rgba[3]);
                gl.clear(gl.COLOR_BUFFER_BIT);
                gl.useProgram(program);
                gl.bindVertexArray(vao);
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, texture);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, normalized.image);
                gl.drawArrays(gl.TRIANGLES, 0, 6);
                gl.bindVertexArray(null);
                if (normalized.shouldClose && normalized.image && typeof normalized.image.close === 'function') {
                    try { normalized.image.close(); } catch (closeErr) { /* ignore */ }
                }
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
                try { gl.deleteTexture(texture); } catch (e) { /* ignore */ }
                try { gl.deleteBuffer(buffer); } catch (e2) { /* ignore */ }
                try { gl.deleteVertexArray(vao); } catch (e3) { /* ignore */ }
                try { gl.deleteProgram(program); } catch (e4) { /* ignore */ }
                emitStatus('destroyed', null);
            }
        };
    }

    function _createCanvas2dRenderer(canvas, options) {
        var ctx = canvas.getContext('2d', { alpha: (options && options.alphaMode) !== 'opaque' });
        if (!ctx) throw new Error('Canvas2D context unavailable.');
        var emitStatus = _makeStatusEmitter(options && options.onStatus, 'canvas2d');
        var lastClear = _normalizeColor(options && options.clearColor);
        var destroyed = false;
        emitStatus('ready', { backend: 'canvas2d' });
        return {
            backend: 'canvas2d',
            resize: function (width, height, dpr) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                var size = _resolveCanvasSize(canvas, width, height, dpr);
                emitStatus('resize', size);
                return size;
            },
            clear: function (color) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                lastClear = _normalizeColor(color || lastClear);
                ctx.save();
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                ctx.fillStyle = lastClear.css;
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.restore();
                return true;
            },
            renderTexture: async function (source) {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                var normalized = await _normalizeTextureSource(source);
                ctx.save();
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                ctx.fillStyle = lastClear.css;
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(normalized.image, 0, 0, canvas.width, canvas.height);
                ctx.restore();
                if (normalized.shouldClose && normalized.image && typeof normalized.image.close === 'function') {
                    try { normalized.image.close(); } catch (closeErr) { /* ignore */ }
                }
                return true;
            },
            submitFrame: function () {
                if (destroyed) throw new Error('Renderer has been destroyed.');
                return true;
            },
            destroy: function () {
                destroyed = true;
                emitStatus('destroyed', null);
            }
        };
    }

    async function createRenderer(options) {
        var opts = options || {};
        if (!opts.canvas) throw new Error('createRenderer requires a canvas.');
        var capabilities = await getGraphicsCapabilities({ forceRefresh: !!opts.forceRefresh });
        var order = _normalizeBackendPreference(opts.preferred, opts.fallback);
        var failures = [];
        for (var i = 0; i < order.length; i++) {
            var backend = order[i];
            if (capabilities.availableBackends.indexOf(backend) === -1) continue;
            try {
                var renderer = null;
                if (backend === 'webgpu') renderer = await _createWebGpuRenderer(opts.canvas, opts, capabilities);
                else if (backend === 'webgl2') renderer = _createWebGlRenderer(opts.canvas, opts, capabilities);
                else if (backend === 'canvas2d') renderer = _createCanvas2dRenderer(opts.canvas, opts, capabilities);
                if (!renderer) continue;
                renderer.resize(opts.width, opts.height, opts.dpr);
                return renderer;
            } catch (e) {
                failures.push({ backend: backend, error: (e && e.message) || 'Renderer creation failed.' });
                _makeStatusEmitter(opts.onStatus, backend)('backend-failed', failures[failures.length - 1]);
            }
        }
        var error = new Error('No graphics backend could be initialized.');
        error.failures = failures;
        throw error;
    }

    root.vellumGraphics = {
        version: MODULE_VERSION,
        getGraphicsCapabilities: getGraphicsCapabilities,
        resolveDevicePixelRatio: _resolveDevicePixelRatio,
        createRenderer: createRenderer
    };
    root.getGraphicsCapabilities = function (options) { return getGraphicsCapabilities(options); };
    root.createRenderer = function (options) { return createRenderer(options); };
})(window);
