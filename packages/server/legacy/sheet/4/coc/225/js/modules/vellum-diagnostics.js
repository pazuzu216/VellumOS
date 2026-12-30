(function () {
    'use strict';

    if (window.vellumDiagnostics && window.vellumDiagnostics.version) return;

    var startedAt = Date.now();
    var channelSeq = 0;
    var socketSeq = 0;
    var channels = new Map();
    var sockets = new Map();
    var perf = {
        fps: 0,
        frameCount: 0,
        droppedFrames: 0,
        lastFrameAt: 0,
        lastSampleAt: 0,
        frameBudgetMs: 16.7,
        frameTimeSum: 0,
        frameSampleCount: 0,
        frameOverBudgetFrames: 0,
        averageFrameMs: 0,
        worstFrameMs: 0,
        frameLoadPercent: 0,
        frameOverBudgetPercent: 0
    };
    var cpuProbe = {
        longTasks: [],
        longTaskSupported: false,
        eventLoopLagMs: 0,
        maxEventLoopLagMs: 0,
        eventLoopLoadPercent: 0
    };
    var gpuProbe = {
        checkedAt: 0,
        vendor: '',
        renderer: '',
        contextType: '',
        contextTypes: typeof WeakMap === 'function' ? new WeakMap() : null,
        sampledAt: 0,
        sampleCount: 0,
        drawCalls: 0,
        canvasFrames: 0,
        pixelFrames: 0,
        pixelWork: 0,
        activeCanvases: typeof Set === 'function' ? new Set() : null,
        estimatedLoadPercent: 0,
        canvasPressurePercent: 0,
        framePressurePercent: 0,
        workPressurePercent: 0,
        surfacePressurePercent: 0,
        animationPressurePercent: 0,
        drawCallsPerSecond: 0,
        canvasFramesPerSecond: 0,
        activeCanvasCount: 0,
        activeAnimationCount: 0
    };
    var cacheSnapshot = {
        status: 'not scanned',
        scannedAt: 0,
        totalBytes: null,
        caches: [],
        error: ''
    };
    var swSnapshot = {
        status: 'unknown',
        scriptURL: '',
        controller: false,
        activeState: '',
        waitingState: '',
        installingState: '',
        upgrade: null,
        updatedAt: 0,
        error: ''
    };

    function safeNow() {
        return Date.now();
    }

    function preciseNow() {
        return window.performance && typeof window.performance.now === 'function' ? window.performance.now() : Date.now();
    }

    function byteLengthOf(value) {
        try {
            if (value == null) return 0;
            if (typeof value === 'string') return value.length * 2;
            if (value instanceof Blob) return value.size || 0;
            if (value instanceof ArrayBuffer) return value.byteLength || 0;
            if (ArrayBuffer.isView(value)) return value.byteLength || 0;
            return JSON.stringify(value).length * 2;
        } catch (_) {
            return 0;
        }
    }

    function ownerFromStack() {
        try {
            var stack = String((new Error()).stack || '');
            var lines = stack.split('\n').slice(2, 8);
            for (var i = 0; i < lines.length; i += 1) {
                var line = lines[i];
                var match = line.match(/(?:\/|\\)(js\/[^):]+\.js)/i);
                if (match && !/vellum-diagnostics\.js/i.test(match[1])) return match[1];
            }
        } catch (_) { }
        return 'unknown';
    }

    function readyStateName(value) {
        if (value === 0) return 'connecting';
        if (value === 1) return 'open';
        if (value === 2) return 'closing';
        if (value === 3) return 'closed';
        return String(value);
    }

    function clampPercent(value) {
        value = Number(value);
        if (!isFinite(value) || value < 0) return 0;
        if (value > 100) return 100;
        return Math.round(value);
    }

    function startFpsSampler() {
        if (typeof window.requestAnimationFrame !== 'function') return;
        function tick(ts) {
            var now = typeof ts === 'number' ? ts : performance.now();
            if (perf.lastFrameAt) {
                var frameMs = now - perf.lastFrameAt;
                if (frameMs > 50) perf.droppedFrames += 1;
                perf.frameTimeSum += frameMs;
                perf.frameSampleCount += 1;
                if (frameMs > perf.worstFrameMs) perf.worstFrameMs = frameMs;
                if (frameMs > perf.frameBudgetMs) perf.frameOverBudgetFrames += 1;
            }
            perf.frameCount += 1;
            if (!perf.lastSampleAt) perf.lastSampleAt = now;
            var elapsed = now - perf.lastSampleAt;
            if (elapsed >= 1000) {
                perf.fps = Math.round((perf.frameCount * 1000) / elapsed);
                perf.averageFrameMs = perf.frameSampleCount ? perf.frameTimeSum / perf.frameSampleCount : 0;
                perf.frameLoadPercent = clampPercent((perf.averageFrameMs / perf.frameBudgetMs) * 100);
                perf.frameOverBudgetPercent = perf.frameSampleCount ? clampPercent((perf.frameOverBudgetFrames / perf.frameSampleCount) * 100) : 0;
                perf.frameCount = 0;
                perf.frameTimeSum = 0;
                perf.frameSampleCount = 0;
                perf.frameOverBudgetFrames = 0;
                perf.worstFrameMs = 0;
                perf.lastSampleAt = now;
            }
            perf.lastFrameAt = now;
            window.requestAnimationFrame(tick);
        }
        window.requestAnimationFrame(tick);
    }

    function startLongTaskProbe() {
        if (typeof PerformanceObserver !== 'function') return;
        try {
            var observer = new PerformanceObserver(function (list) {
                var entries = list && typeof list.getEntries === 'function' ? list.getEntries() : [];
                for (var i = 0; i < entries.length; i += 1) {
                    cpuProbe.longTasks.push({
                        startTime: entries[i].startTime || 0,
                        duration: entries[i].duration || 0
                    });
                }
                pruneLongTasks();
            });
            observer.observe({ entryTypes: ['longtask'] });
            cpuProbe.longTaskSupported = true;
        } catch (_) { }
    }

    function startEventLoopSampler() {
        if (typeof window.setInterval !== 'function') return;
        var sampleMs = 500;
        var last = performance && typeof performance.now === 'function' ? performance.now() : Date.now();
        window.setInterval(function () {
            var now = performance && typeof performance.now === 'function' ? performance.now() : Date.now();
            var lag = Math.max(0, now - last - sampleMs);
            cpuProbe.eventLoopLagMs = Math.round(lag);
            if (lag > cpuProbe.maxEventLoopLagMs) cpuProbe.maxEventLoopLagMs = Math.round(lag);
            var load = clampPercent((lag / sampleMs) * 100);
            cpuProbe.eventLoopLoadPercent = Math.round((cpuProbe.eventLoopLoadPercent * 0.7) + (load * 0.3));
            last = now;
        }, sampleMs);
    }

    function pruneLongTasks() {
        var now = performance && typeof performance.now === 'function' ? performance.now() : 0;
        var cutoff = Math.max(0, now - 5000);
        cpuProbe.longTasks = cpuProbe.longTasks.filter(function (task) {
            return (task.startTime || 0) >= cutoff;
        });
    }

    function canvasPixelCount(canvas) {
        if (!canvas) return 0;
        return Math.max(0, (Number(canvas.width) || 0) * (Number(canvas.height) || 0));
    }

    function canvasIgnoresGpuProbe(canvas) {
        try {
            return !!(canvas && canvas.hasAttribute && canvas.hasAttribute('data-vellum-gpu-ignore'));
        } catch (_) {
            return false;
        }
    }

    function canvasDrawPixelEstimate(canvas, method, args, contextKind) {
        var canvasPixels = canvasPixelCount(canvas);
        if (!canvasPixels) return 0;
        var width;
        var height;
        if (method === 'clearRect' || method === 'fillRect' || method === 'strokeRect') {
            width = Math.abs(Number(args[2]) || 0);
            height = Math.abs(Number(args[3]) || 0);
            if (width && height) return Math.min(canvasPixels, width * height);
        }
        if (method === 'drawImage') {
            if (args.length >= 9) {
                width = Math.abs(Number(args[7]) || 0);
                height = Math.abs(Number(args[8]) || 0);
            } else if (args.length >= 5) {
                width = Math.abs(Number(args[3]) || 0);
                height = Math.abs(Number(args[4]) || 0);
            } else if (args[0]) {
                width = Number(args[0].videoWidth || args[0].naturalWidth || args[0].width) || 0;
                height = Number(args[0].videoHeight || args[0].naturalHeight || args[0].height) || 0;
            }
            if (width && height) return Math.min(canvasPixels, width * height);
        }
        if (method === 'putImageData' && args[0]) {
            width = Number(args[0].width) || 0;
            height = Number(args[0].height) || 0;
            if (width && height) return Math.min(canvasPixels, width * height);
        }
        if (method === 'fillText' || method === 'strokeText') {
            return Math.min(canvasPixels * 0.02, Math.max(512, String(args[0] || '').length * 320));
        }
        if (method === 'clear' || method === 'blitFramebuffer') return canvasPixels;
        if (contextKind === 'webgl') return canvasPixels * 0.25;
        if (method === 'fill') return canvasPixels * 0.25;
        return canvasPixels * 0.1;
    }

    function recordCanvasDraw(canvas, record, method, args, contextKind) {
        if (!record || record.ignored) return;
        var now = preciseNow();
        var pixels = canvasPixelCount(canvas);
        gpuProbe.drawCalls += 1;
        gpuProbe.pixelWork += canvasDrawPixelEstimate(canvas, method, args, contextKind);
        record.lastDrawAt = now;
        var frameSlot = Math.floor(now / perf.frameBudgetMs);
        if (record.lastFrameSlot !== frameSlot) {
            record.lastFrameSlot = frameSlot;
            gpuProbe.canvasFrames += 1;
            gpuProbe.pixelFrames += pixels;
        }
        if (gpuProbe.activeCanvases) gpuProbe.activeCanvases.add(canvas);
    }

    function wrapCanvasDrawMethods(context, canvas, record, contextKind) {
        if (!context || record.ignored) return;
        var methodNames = contextKind === 'webgl'
            ? ['clear', 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'blitFramebuffer']
            : ['clearRect', 'fillRect', 'strokeRect', 'drawImage', 'putImageData', 'fill', 'stroke', 'fillText', 'strokeText'];
        methodNames.forEach(function (methodName) {
            var original = context[methodName];
            if (typeof original !== 'function') return;
            try {
                context[methodName] = function () {
                    recordCanvasDraw(canvas, record, methodName, arguments, contextKind);
                    return original.apply(this, arguments);
                };
            } catch (_) { }
        });
    }

    function instrumentCanvasContext(context, canvas, record, contextKind) {
        var flag = contextKind === 'webgl' ? 'webglInstrumented' : 'canvas2dInstrumented';
        if (record[flag]) return;
        record[flag] = true;
        wrapCanvasDrawMethods(context, canvas, record, contextKind);
    }

    function installCanvasProbe() {
        var proto = window.HTMLCanvasElement && window.HTMLCanvasElement.prototype;
        if (!proto || typeof proto.getContext !== 'function' || proto.getContext.__vellumDiagnosticsWrapped) return;
        var originalGetContext = proto.getContext;
        proto.getContext = function (type) {
            var result = originalGetContext.apply(this, arguments);
            if (result && gpuProbe.contextTypes) {
                try {
                    var name = String(type || '').toLowerCase();
                    var record = gpuProbe.contextTypes.get(this) || {};
                    record.ignored = canvasIgnoresGpuProbe(this);
                    if (name.indexOf('webgl') !== -1) {
                        record.webgl = true;
                        instrumentCanvasContext(result, this, record, 'webgl');
                    } else if (name === '2d') {
                        record.canvas2d = true;
                        instrumentCanvasContext(result, this, record, 'canvas2d');
                    }
                    gpuProbe.contextTypes.set(this, record);
                } catch (_) { }
            }
            return result;
        };
        proto.getContext.__vellumDiagnosticsWrapped = true;
        proto.getContext.__vellumOriginal = originalGetContext;
        adoptExistingCanvasContexts();
    }

    function adoptExistingCanvasContexts() {
        var registry = window.VellumCanvasContextRegistry;
        if (!registry || typeof registry.getRecord !== 'function' || !gpuProbe.contextTypes) return;
        var canvases = document && document.getElementsByTagName ? document.getElementsByTagName('canvas') : [];
        for (var i = 0; i < canvases.length; i += 1) {
            var canvas = canvases[i];
            var registryRecord = registry.getRecord(canvas);
            if (!registryRecord || !registryRecord.contexts) continue;
            var probeRecord = gpuProbe.contextTypes.get(canvas) || {};
            probeRecord.ignored = canvasIgnoresGpuProbe(canvas);
            Object.keys(registryRecord.contexts).forEach(function (type) {
                var context = registryRecord.contexts[type];
                if (!context) return;
                if (type.indexOf('webgl') !== -1) {
                    probeRecord.webgl = true;
                    instrumentCanvasContext(context, canvas, probeRecord, 'webgl');
                } else if (type === '2d') {
                    probeRecord.canvas2d = true;
                    instrumentCanvasContext(context, canvas, probeRecord, 'canvas2d');
                }
            });
            gpuProbe.contextTypes.set(canvas, probeRecord);
        }
    }

    function resetGpuActivityWindow(now) {
        gpuProbe.sampledAt = now;
        gpuProbe.drawCalls = 0;
        gpuProbe.canvasFrames = 0;
        gpuProbe.pixelFrames = 0;
        gpuProbe.pixelWork = 0;
        if (gpuProbe.activeCanvases) gpuProbe.activeCanvases.clear();
    }

    function sampleGpuActivity(viewportPixels, visibleCanvasPixels, activeAnimationCount) {
        var now = preciseNow();
        if (!gpuProbe.sampledAt) {
            resetGpuActivityWindow(now);
            return gpuProbe;
        }
        var elapsed = now - gpuProbe.sampledAt;
        if (elapsed < 250) return gpuProbe;

        var seconds = Math.max(0.001, elapsed / 1000);
        var targetPixelRate = Math.max(1, viewportPixels * 60);
        var drawCallsPerSecond = gpuProbe.drawCalls / seconds;
        var canvasFramesPerSecond = gpuProbe.canvasFrames / seconds;
        var framePixelRate = gpuProbe.pixelFrames / seconds;
        var workPixelRate = gpuProbe.pixelWork / seconds;
        var framePressure = Math.min(100, (framePixelRate / (targetPixelRate * 2)) * 100);
        var workPressure = Math.min(100, (workPixelRate / (targetPixelRate * 2)) * 100);
        var canvasPressure = Math.max(framePressure, workPressure);
        var activeCanvasCount = gpuProbe.activeCanvases ? gpuProbe.activeCanvases.size : (gpuProbe.drawCalls ? 1 : 0);
        var idleCompositorFloor = document && document.visibilityState === 'hidden' ? 0 : 1;
        var surfacePressure = Math.max(idleCompositorFloor, Math.min(20, (Math.max(0, visibleCanvasPixels) / viewportPixels) * 8));
        var animationPressure = Math.min(25, Math.max(0, activeAnimationCount) * 2.5);
        var compositorPressure = Math.min(35, surfacePressure + animationPressure);
        var fpsPressure = 0;
        if ((activeCanvasCount || activeAnimationCount) && perf.fps && perf.fps < 55) {
            var activityWeight = Math.min(1, Math.max(0.15, Math.max(framePressure, compositorPressure / 2) / 25));
            fpsPressure = Math.min(40, (55 - perf.fps) * 2 * activityWeight);
        }
        var rawEstimate = Math.min(100, Math.max(canvasPressure, compositorPressure, fpsPressure));
        gpuProbe.estimatedLoadPercent = gpuProbe.sampleCount
            ? (gpuProbe.estimatedLoadPercent * 0.45) + (rawEstimate * 0.55)
            : rawEstimate;
        gpuProbe.canvasPressurePercent = canvasPressure;
        gpuProbe.framePressurePercent = framePressure;
        gpuProbe.workPressurePercent = workPressure;
        gpuProbe.surfacePressurePercent = surfacePressure;
        gpuProbe.animationPressurePercent = animationPressure;
        gpuProbe.drawCallsPerSecond = drawCallsPerSecond;
        gpuProbe.canvasFramesPerSecond = canvasFramesPerSecond;
        gpuProbe.activeCanvasCount = activeCanvasCount;
        gpuProbe.activeAnimationCount = activeAnimationCount;
        gpuProbe.sampleCount += 1;
        resetGpuActivityWindow(now);
        return gpuProbe;
    }

    function installBroadcastChannelProbe() {
        var OriginalBroadcastChannel = window.BroadcastChannel;
        if (typeof OriginalBroadcastChannel !== 'function' || OriginalBroadcastChannel.__vellumDiagnosticsWrapped) return;

        function TrackedBroadcastChannel(name) {
            var channel = new OriginalBroadcastChannel(name);
            var id = 'bc-' + (++channelSeq);
            var record = {
                id: id,
                name: String(name || ''),
                owner: ownerFromStack(),
                createdAt: safeNow(),
                closedAt: 0,
                state: 'open',
                sentMessages: 0,
                receivedMessages: 0,
                sentBytes: 0,
                receivedBytes: 0,
                lastSentAt: 0,
                lastReceivedAt: 0,
                lastError: ''
            };
            channels.set(id, record);

            var originalPost = channel.postMessage && channel.postMessage.bind(channel);
            if (originalPost) {
                channel.postMessage = function (message) {
                    record.sentMessages += 1;
                    record.sentBytes += byteLengthOf(message);
                    record.lastSentAt = safeNow();
                    return originalPost(message);
                };
            }

            try {
                channel.addEventListener('message', function (event) {
                    record.receivedMessages += 1;
                    record.receivedBytes += byteLengthOf(event && event.data);
                    record.lastReceivedAt = safeNow();
                });
                channel.addEventListener('messageerror', function () {
                    record.lastError = 'messageerror';
                });
            } catch (_) { }

            var originalClose = channel.close && channel.close.bind(channel);
            if (originalClose) {
                channel.close = function () {
                    record.state = 'closed';
                    record.closedAt = safeNow();
                    return originalClose();
                };
            }

            return channel;
        }

        TrackedBroadcastChannel.prototype = OriginalBroadcastChannel.prototype;
        Object.keys(OriginalBroadcastChannel).forEach(function (key) {
            try { TrackedBroadcastChannel[key] = OriginalBroadcastChannel[key]; } catch (_) { }
        });
        TrackedBroadcastChannel.__vellumDiagnosticsWrapped = true;
        TrackedBroadcastChannel.__vellumOriginal = OriginalBroadcastChannel;
        window.BroadcastChannel = TrackedBroadcastChannel;
    }

    function installWebSocketProbe() {
        var OriginalWebSocket = window.WebSocket;
        if (typeof OriginalWebSocket !== 'function' || OriginalWebSocket.__vellumDiagnosticsWrapped) return;

        function TrackedWebSocket(url, protocols) {
            var socket = protocols !== undefined ? new OriginalWebSocket(url, protocols) : new OriginalWebSocket(url);
            var id = 'ws-' + (++socketSeq);
            var record = {
                id: id,
                url: String(url || ''),
                owner: ownerFromStack(),
                createdAt: safeNow(),
                closedAt: 0,
                readyState: readyStateName(socket.readyState),
                sentMessages: 0,
                receivedMessages: 0,
                sentBytes: 0,
                receivedBytes: 0,
                lastSentAt: 0,
                lastReceivedAt: 0,
                closeCode: '',
                closeReason: '',
                errorCount: 0
            };
            sockets.set(id, record);

            socket.addEventListener('open', function () {
                record.readyState = 'open';
            });
            socket.addEventListener('message', function (event) {
                record.readyState = readyStateName(socket.readyState);
                record.receivedMessages += 1;
                record.receivedBytes += byteLengthOf(event && event.data);
                record.lastReceivedAt = safeNow();
            });
            socket.addEventListener('error', function () {
                record.errorCount += 1;
                record.readyState = readyStateName(socket.readyState);
            });
            socket.addEventListener('close', function (event) {
                record.readyState = 'closed';
                record.closedAt = safeNow();
                record.closeCode = event && event.code !== undefined ? String(event.code) : '';
                record.closeReason = event && event.reason ? String(event.reason) : '';
            });

            var originalSend = socket.send && socket.send.bind(socket);
            if (originalSend) {
                socket.send = function (data) {
                    record.sentMessages += 1;
                    record.sentBytes += byteLengthOf(data);
                    record.lastSentAt = safeNow();
                    record.readyState = readyStateName(socket.readyState);
                    return originalSend(data);
                };
            }
            return socket;
        }

        TrackedWebSocket.prototype = OriginalWebSocket.prototype;
        ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (key) {
            try { TrackedWebSocket[key] = OriginalWebSocket[key]; } catch (_) { }
        });
        TrackedWebSocket.__vellumDiagnosticsWrapped = true;
        TrackedWebSocket.__vellumOriginal = OriginalWebSocket;
        window.WebSocket = TrackedWebSocket;
    }

    function getTrackedBroadcastChannels() {
        try {
            var registry = window.VellumTransportDiagnostics;
            if (registry && typeof registry.getBroadcastChannels === 'function') {
                return registry.getBroadcastChannels();
            }
        } catch (_) { }
        return Array.from(channels.values());
    }

    function getTrackedWebSockets() {
        try {
            var registry = window.VellumTransportDiagnostics;
            if (registry && typeof registry.getWebSockets === 'function') {
                return registry.getWebSockets();
            }
        } catch (_) { }
        return Array.from(sockets.values()).map(function (socket) {
            var copy = {};
            Object.keys(socket).forEach(function (key) { copy[key] = socket[key]; });
            return copy;
        });
    }

    function collectPerformance() {
        var memory = null;
        try {
            if (performance && performance.memory) {
                memory = {
                    usedJSHeapSize: performance.memory.usedJSHeapSize || 0,
                    totalJSHeapSize: performance.memory.totalJSHeapSize || 0,
                    jsHeapSizeLimit: performance.memory.jsHeapSizeLimit || 0
                };
            }
        } catch (_) { }
        var cpu = collectCpu();
        var gpu = collectGpu();
        return {
            fps: perf.fps,
            droppedFrames: perf.droppedFrames,
            averageFrameMs: perf.averageFrameMs || 0,
            worstFrameMs: perf.worstFrameMs || 0,
            frameLoadPercent: perf.frameLoadPercent || 0,
            frameOverBudgetPercent: perf.frameOverBudgetPercent || 0,
            cpu: cpu,
            gpu: gpu,
            uptimeMs: safeNow() - startedAt,
            memory: memory,
            domNodes: document && document.getElementsByTagName ? document.getElementsByTagName('*').length : 0,
            canvases: document && document.getElementsByTagName ? document.getElementsByTagName('canvas').length : 0,
            images: document && document.images ? document.images.length : 0,
            iframes: document && document.getElementsByTagName ? document.getElementsByTagName('iframe').length : 0
        };
    }

    function collectCpu() {
        pruneLongTasks();
        var longTaskWindowMs = 5000;
        var totalLongTaskMs = cpuProbe.longTasks.reduce(function (sum, task) {
            return sum + (task.duration || 0);
        }, 0);
        var longTaskPercent = clampPercent((totalLongTaskMs / longTaskWindowMs) * 100);
        var estimated = clampPercent(Math.max(
            longTaskPercent,
            cpuProbe.eventLoopLoadPercent || 0,
            perf.frameOverBudgetPercent || 0
        ));
        return {
            estimatedLoadPercent: estimated,
            longTaskPercent: longTaskPercent,
            longTaskCount: cpuProbe.longTasks.length,
            longTaskSupported: !!cpuProbe.longTaskSupported,
            eventLoopLagMs: cpuProbe.eventLoopLagMs || 0,
            maxEventLoopLagMs: cpuProbe.maxEventLoopLagMs || 0,
            eventLoopLoadPercent: cpuProbe.eventLoopLoadPercent || 0
        };
    }

    function detectGpuInfo() {
        if (gpuProbe.checkedAt) return gpuProbe;
        gpuProbe.checkedAt = safeNow();
        try {
            var canvas = document.createElement('canvas');
            var gl = canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
            if (!gl) return gpuProbe;
            gpuProbe.contextType = gl.constructor && gl.constructor.name || 'WebGL';
            var debugInfo = gl.getExtension && gl.getExtension('WEBGL_debug_renderer_info');
            if (debugInfo) {
                gpuProbe.vendor = gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || '';
                gpuProbe.renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '';
            } else {
                gpuProbe.vendor = gl.getParameter(gl.VENDOR) || '';
                gpuProbe.renderer = gl.getParameter(gl.RENDERER) || '';
            }
        } catch (_) { }
        return gpuProbe;
    }

    function collectGpu() {
        var canvases = document && document.getElementsByTagName ? document.getElementsByTagName('canvas') : [];
        var canvasPixels = 0;
        var canvasBytes = 0;
        var visibleCanvasPixels = 0;
        var webglCanvases = 0;
        var canvas2dCanvases = 0;
        for (var i = 0; i < canvases.length; i += 1) {
            var canvas = canvases[i];
            var pixels = Math.max(0, (canvas.width || 0) * (canvas.height || 0));
            canvasPixels += pixels;
            canvasBytes += pixels * 4;
            if (!canvasIgnoresGpuProbe(canvas) && canvas.getBoundingClientRect) {
                try {
                    var rect = canvas.getBoundingClientRect();
                    var visibleWidth = Math.max(0, Math.min(window.innerWidth || 0, rect.right) - Math.max(0, rect.left));
                    var visibleHeight = Math.max(0, Math.min(window.innerHeight || 0, rect.bottom) - Math.max(0, rect.top));
                    visibleCanvasPixels += visibleWidth * visibleHeight;
                } catch (_) { }
            }
            if (gpuProbe.contextTypes) {
                try {
                    var record = gpuProbe.contextTypes.get(canvas);
                    if (record && record.webgl) webglCanvases += 1;
                    if (record && record.canvas2d) canvas2dCanvases += 1;
                } catch (_) { }
            }
        }
        var viewportPixels = Math.max(1, (window.innerWidth || 1) * (window.innerHeight || 1));
        var activeAnimationCount = 0;
        try {
            var animations = document && typeof document.getAnimations === 'function' ? document.getAnimations() : [];
            for (var animationIndex = 0; animationIndex < animations.length; animationIndex += 1) {
                var animation = animations[animationIndex];
                var target = animation.effect && animation.effect.target;
                if (animation.playState !== 'running') continue;
                if (target && target.closest && target.closest('#taskManagerPanel')) continue;
                activeAnimationCount += 1;
            }
        } catch (_) { }
        var activity = sampleGpuActivity(viewportPixels, visibleCanvasPixels, activeAnimationCount);
        var info = detectGpuInfo();
        return {
            estimatedLoadPercent: clampPercent(activity.estimatedLoadPercent),
            canvasPressurePercent: clampPercent(activity.canvasPressurePercent),
            framePressurePercent: clampPercent(activity.framePressurePercent),
            workPressurePercent: clampPercent(activity.workPressurePercent),
            surfacePressurePercent: clampPercent(activity.surfacePressurePercent),
            animationPressurePercent: clampPercent(activity.animationPressurePercent),
            drawCallsPerSecond: Math.round(activity.drawCallsPerSecond || 0),
            canvasFramesPerSecond: Math.round(activity.canvasFramesPerSecond || 0),
            activeCanvasCount: activity.activeCanvasCount || 0,
            activeAnimationCount: activity.activeAnimationCount || 0,
            frameLoadPercent: perf.frameLoadPercent || 0,
            frameOverBudgetPercent: perf.frameOverBudgetPercent || 0,
            canvasCount: canvases.length || 0,
            canvasPixels: canvasPixels,
            canvasBytes: canvasBytes,
            webglCanvases: webglCanvases,
            canvas2dCanvases: canvas2dCanvases,
            vendor: info.vendor || '',
            renderer: info.renderer || '',
            contextType: info.contextType || ''
        };
    }

    function refreshServiceWorker() {
        if (!navigator.serviceWorker || typeof navigator.serviceWorker.getRegistration !== 'function') {
            swSnapshot = {
                status: 'unsupported',
                scriptURL: '',
                controller: false,
                activeState: '',
                waitingState: '',
                installingState: '',
                upgrade: null,
                updatedAt: safeNow(),
                error: ''
            };
            return Promise.resolve(swSnapshot);
        }
        return navigator.serviceWorker.getRegistration().then(function (registration) {
            var controller = navigator.serviceWorker.controller || null;
            var active = registration && registration.active;
            var waiting = registration && registration.waiting;
            var installing = registration && registration.installing;
            swSnapshot = {
                status: active ? 'active' : (waiting ? 'waiting' : (installing ? 'installing' : 'registered')),
                scriptURL: (controller && controller.scriptURL) || (active && active.scriptURL) || '',
                controller: !!controller,
                activeState: active && active.state || '',
                waitingState: waiting && waiting.state || '',
                installingState: installing && installing.state || '',
                upgrade: window.__vellumServiceWorkerUpgradeStatus || null,
                updatedAt: safeNow(),
                error: ''
            };
            if (typeof window.getVellumServiceWorkerUpgradeStatus !== 'function') return swSnapshot;
            return window.getVellumServiceWorkerUpgradeStatus({ preferWaiting: true }).then(function (upgrade) {
                swSnapshot.upgrade = upgrade || null;
                swSnapshot.updatedAt = safeNow();
                return swSnapshot;
            }).catch(function (error) {
                swSnapshot.upgradeError = error && error.message ? String(error.message) : String(error || 'upgrade status error');
                return swSnapshot;
            });
        }).catch(function (error) {
            swSnapshot.error = error && error.message ? String(error.message) : String(error || 'service worker error');
            swSnapshot.updatedAt = safeNow();
            return swSnapshot;
        });
    }

    function refreshCaches() {
        if (!window.caches || typeof window.caches.keys !== 'function') {
            cacheSnapshot = {
                status: 'unsupported',
                scannedAt: safeNow(),
                totalBytes: null,
                caches: [],
                error: ''
            };
            return Promise.resolve(cacheSnapshot);
        }
        cacheSnapshot.status = 'scanning';
        cacheSnapshot.error = '';
        return window.caches.keys().then(function (names) {
            return Promise.all((names || []).map(function (name) {
                return window.caches.open(name).then(function (cache) {
                    return cache.keys().then(function (requests) {
                        var total = 0;
                        var entries = [];
                        return Promise.all(requests.map(function (request) {
                            return cache.match(request).then(function (response) {
                                var size = 0;
                                try {
                                    var header = response && response.headers && response.headers.get('content-length');
                                    size = header ? parseInt(header, 10) || 0 : 0;
                                } catch (_) { size = 0; }
                                if (size) {
                                    total += size;
                                    entries.push({ url: request.url, bytes: size });
                                    return null;
                                }
                                if (response && typeof response.clone === 'function' && typeof response.blob === 'function') {
                                    return response.clone().blob().then(function (blob) {
                                        size = blob && blob.size || 0;
                                        total += size;
                                        entries.push({ url: request.url, bytes: size });
                                    }).catch(function () {
                                        entries.push({ url: request.url, bytes: null });
                                    });
                                }
                                entries.push({ url: request.url, bytes: null });
                                return null;
                            }).catch(function () {
                                entries.push({ url: request.url, bytes: null });
                            });
                        })).then(function () {
                            entries.sort(function (a, b) { return (b.bytes || 0) - (a.bytes || 0); });
                            return { name: name, entryCount: requests.length, bytes: total, entries: entries.slice(0, 8) };
                        });
                    });
                });
            })).then(function (cachesInfo) {
                var totalBytes = cachesInfo.reduce(function (sum, item) { return sum + (item.bytes || 0); }, 0);
                cacheSnapshot = {
                    status: 'ready',
                    scannedAt: safeNow(),
                    totalBytes: totalBytes,
                    caches: cachesInfo,
                    error: ''
                };
                return cacheSnapshot;
            });
        }).catch(function (error) {
            cacheSnapshot = {
                status: 'error',
                scannedAt: safeNow(),
                totalBytes: null,
                caches: [],
                error: error && error.message ? String(error.message) : String(error || 'cache scan error')
            };
            return cacheSnapshot;
        });
    }

    window.vellumDiagnostics = {
        version: '1.6.0',
        startedAt: startedAt,
        getSnapshot: function () {
            return {
                version: '1.6.0',
                startedAt: startedAt,
                performance: collectPerformance(),
                lifecycle: window.VellumLifecycle && typeof window.VellumLifecycle.getSnapshot === 'function'
                    ? window.VellumLifecycle.getSnapshot(false)
                    : { version: '', capturedAt: safeNow(), totals: {}, scopes: [] },
                ipc: window.VellumIPC && typeof window.VellumIPC.getSnapshot === 'function'
                    ? window.VellumIPC.getSnapshot()
                    : { version: '', channels: [], intents: [], pendingDeliveries: 0, totals: {} },
                health: window.VellumHealth && typeof window.VellumHealth.getSnapshot === 'function'
                    ? window.VellumHealth.getSnapshot()
                    : { version: '', global: {}, totals: {}, instances: [], incidents: [] },
                instanceCoordinator: window.VellumInstanceCoordinator && typeof window.VellumInstanceCoordinator.getSnapshot === 'function'
                    ? window.VellumInstanceCoordinator.getSnapshot()
                    : { version: '', local: {}, owners: {}, owns: {}, peers: [], surfaces: [], connections: [], transport: {} },
                resumeCoordinator: window.VellumResumeCoordinator && typeof window.VellumResumeCoordinator.getSnapshot === 'function'
                    ? window.VellumResumeCoordinator.getSnapshot()
                    : { version: '', phase: 'unavailable', state: {}, hooks: [], history: [] },
                broadcastChannels: getTrackedBroadcastChannels(),
                webSockets: getTrackedWebSockets(),
                serviceWorker: swSnapshot,
                cache: cacheSnapshot,
                piDiagnostics: window.VellumPiDiagnostics && typeof window.VellumPiDiagnostics.getSnapshot === 'function'
                    ? window.VellumPiDiagnostics.getSnapshot()
                    : null,
                clientProfile: window.VellumClientProfile && typeof window.VellumClientProfile.getSnapshot === 'function'
                    ? window.VellumClientProfile.getSnapshot()
                    : null,
                storage: window.storageHealth && typeof window.storageHealth.getStatus === 'function'
                    ? window.storageHealth.getStatus()
                    : null
            };
        },
        refreshServiceWorker: refreshServiceWorker,
        refreshCaches: refreshCaches
    };

    installBroadcastChannelProbe();
    installWebSocketProbe();
    installCanvasProbe();
    startFpsSampler();
    startLongTaskProbe();
    startEventLoopSampler();
    refreshServiceWorker();
    if (window.VellumLazyFeatures && typeof window.VellumLazyFeatures.register === 'function') {
        window.VellumLazyFeatures.register('diagnostics', {
            vellumDiagnostics: window.vellumDiagnostics
        });
    }
})();
