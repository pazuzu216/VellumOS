(function () {
    'use strict';

    function nowMs() {
        return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    }

    function clamp(value, min, max) {
        var number = Number(value);
        if (!isFinite(number)) number = min;
        if (number < min) return min;
        if (number > max) return max;
        return number;
    }

    function toNumber(value, fallback) {
        var number = Number(value);
        return isFinite(number) ? number : Number(fallback || 0);
    }

    function distancePointToSegment(point, a, b) {
        var px = point.x;
        var py = point.y;
        var ax = a.x;
        var ay = a.y;
        var bx = b.x;
        var by = b.y;
        var dx = bx - ax;
        var dy = by - ay;
        var lengthSq = dx * dx + dy * dy;
        if (lengthSq <= 0.0000001) {
            var sx = px - ax;
            var sy = py - ay;
            return Math.sqrt(sx * sx + sy * sy);
        }
        var t = clamp(((px - ax) * dx + (py - ay) * dy) / lengthSq, 0, 1);
        var x = ax + dx * t;
        var y = ay + dy * t;
        var ox = px - x;
        var oy = py - y;
        return Math.sqrt(ox * ox + oy * oy);
    }

    function simplifyLine(points, epsilon) {
        if (!Array.isArray(points) || points.length <= 2) return points || [];
        var maxDistance = 0;
        var splitIndex = 0;
        var first = points[0];
        var last = points[points.length - 1];
        for (var index = 1; index < points.length - 1; index += 1) {
            var distance = distancePointToSegment(points[index], first, last);
            if (distance > maxDistance) {
                maxDistance = distance;
                splitIndex = index;
            }
        }
        if (maxDistance <= epsilon) return [first, last];
        var left = simplifyLine(points.slice(0, splitIndex + 1), epsilon);
        var right = simplifyLine(points.slice(splitIndex), epsilon);
        return left.slice(0, -1).concat(right);
    }

    function simplifyClosedPolygon(points, maxPoints) {
        var source = Array.isArray(points) ? points.slice() : [];
        if (source.length <= 3) return source;
        var limit = Math.max(3, Math.min(256, Math.round(toNumber(maxPoints, 96))));
        var epsilon = 0.0025;
        var simplified = source;
        while (simplified.length > limit && epsilon < 0.08) {
            var closed = source.concat([source[0]]);
            simplified = simplifyLine(closed, epsilon).slice(0, -1);
            epsilon *= 1.55;
        }
        if (simplified.length > limit) {
            var reduced = [];
            var step = simplified.length / limit;
            for (var index = 0; index < limit; index += 1) {
                reduced.push(simplified[Math.floor(index * step)]);
            }
            simplified = reduced;
        }
        return simplified.length >= 3 ? simplified : source.slice(0, Math.min(source.length, limit));
    }

    function cross(o, a, b) {
        return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    }

    function convexHull(points) {
        var sorted = (Array.isArray(points) ? points : []).slice().sort(function (a, b) {
            return a.x === b.x ? a.y - b.y : a.x - b.x;
        });
        if (sorted.length <= 3) return sorted;
        var lower = [];
        sorted.forEach(function (point) {
            while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) {
                lower.pop();
            }
            lower.push(point);
        });
        var upper = [];
        for (var index = sorted.length - 1; index >= 0; index -= 1) {
            var candidate = sorted[index];
            while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], candidate) <= 0) {
                upper.pop();
            }
            upper.push(candidate);
        }
        lower.pop();
        upper.pop();
        return lower.concat(upper);
    }

    function polygonArea(points) {
        if (!Array.isArray(points) || points.length < 3) return 0;
        var area = 0;
        for (var index = 0; index < points.length; index += 1) {
            var current = points[index];
            var next = points[(index + 1) % points.length];
            area += current.x * next.y - next.x * current.y;
        }
        return Math.abs(area) / 2;
    }

    function polygonBounds(points) {
        var bounds = { minX: 1, minY: 1, maxX: 0, maxY: 0 };
        (Array.isArray(points) ? points : []).forEach(function (point) {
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
        var minX = Math.max(a.minX, b.minX);
        var minY = Math.max(a.minY, b.minY);
        var maxX = Math.min(a.maxX, b.maxX);
        var maxY = Math.min(a.maxY, b.maxY);
        var overlap = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
        var smaller = Math.max(0.000001, Math.min(boundsArea(a), boundsArea(b)));
        return overlap / smaller;
    }

    async function readInputPixels(message) {
        if (message.imageData && message.imageData.data) {
            return {
                width: Math.max(1, Math.round(toNumber(message.width || message.imageData.width, 1))),
                height: Math.max(1, Math.round(toNumber(message.height || message.imageData.height, 1))),
                data: message.imageData.data
            };
        }
        var bitmap = message.imageBitmap;
        var width = Math.max(1, Math.round(toNumber(message.width || bitmap && bitmap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(message.height || bitmap && bitmap.height, 1)));
        if (!bitmap || typeof OffscreenCanvas === 'undefined') {
            throw new Error('IMAGE_BITMAP_UNAVAILABLE');
        }
        var canvas = new OffscreenCanvas(width, height);
        var context = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
        if (!context) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
        context.drawImage(bitmap, 0, 0, width, height);
        if (typeof bitmap.close === 'function') {
            try {
                bitmap.close();
            } catch (error) {
            }
        }
        return {
            width: width,
            height: height,
            data: context.getImageData(0, 0, width, height).data
        };
    }

    function buildLuminance(pixels, width, height) {
        var total = width * height;
        var luma = new Float32Array(total);
        var saturation = new Float32Array(total);
        for (var index = 0; index < total; index += 1) {
            var offset = index * 4;
            var r = pixels[offset] / 255;
            var g = pixels[offset + 1] / 255;
            var b = pixels[offset + 2] / 255;
            var max = Math.max(r, g, b);
            var min = Math.min(r, g, b);
            luma[index] = r * 0.299 + g * 0.587 + b * 0.114;
            saturation[index] = max <= 0 ? 0 : (max - min) / max;
        }
        return { luma: luma, saturation: saturation };
    }

    function normalizeScores(scores) {
        var min = Infinity;
        var max = -Infinity;
        for (var index = 0; index < scores.length; index += 1) {
            var value = scores[index];
            if (value < min) min = value;
            if (value > max) max = value;
        }
        var span = max - min;
        if (!isFinite(span) || span < 0.00001) return false;
        for (var scoreIndex = 0; scoreIndex < scores.length; scoreIndex += 1) {
            scores[scoreIndex] = clamp((scores[scoreIndex] - min) / span, 0, 1);
        }
        return true;
    }

    function getSensitivity(options) {
        return clamp(toNumber(options && options.sensitivity, 1.8), 1, 3);
    }

    function spreadScores(scores, width, height, radius, blend) {
        var total = width * height;
        var output = new Float32Array(total);
        var safeRadius = Math.max(0, Math.min(3, Math.round(toNumber(radius, 0))));
        var safeBlend = clamp(toNumber(blend, 0.35), 0, 0.8);
        if (!safeRadius || safeBlend <= 0) return scores;
        for (var y = 0; y < height; y += 1) {
            for (var x = 0; x < width; x += 1) {
                var index = y * width + x;
                var maxScore = scores[index];
                for (var dy = -safeRadius; dy <= safeRadius; dy += 1) {
                    var yy = Math.min(height - 1, Math.max(0, y + dy));
                    for (var dx = -safeRadius; dx <= safeRadius; dx += 1) {
                        var xx = Math.min(width - 1, Math.max(0, x + dx));
                        var candidate = scores[yy * width + xx];
                        if (candidate > maxScore) maxScore = candidate;
                    }
                }
                output[index] = scores[index] * (1 - safeBlend) + maxScore * safeBlend;
            }
        }
        return output;
    }

    function boxBlurFloat(source, width, height, radius) {
        var safeRadius = Math.max(0, Math.min(48, Math.round(toNumber(radius, 0))));
        var total = width * height;
        if (!safeRadius) return new Float32Array(source);
        var temp = new Float32Array(total);
        var output = new Float32Array(total);
        for (var y = 0; y < height; y += 1) {
            var rowOffset = y * width;
            var running = 0;
            for (var x = -safeRadius; x <= safeRadius; x += 1) {
                running += source[rowOffset + Math.min(width - 1, Math.max(0, x))];
            }
            for (var hx = 0; hx < width; hx += 1) {
                temp[rowOffset + hx] = running / (safeRadius * 2 + 1);
                var removeX = Math.max(0, hx - safeRadius);
                var addX = Math.min(width - 1, hx + safeRadius + 1);
                running += source[rowOffset + addX] - source[rowOffset + removeX];
            }
        }
        for (var vx = 0; vx < width; vx += 1) {
            var column = 0;
            for (var yy = -safeRadius; yy <= safeRadius; yy += 1) {
                column += temp[Math.min(height - 1, Math.max(0, yy)) * width + vx];
            }
            for (var vy = 0; vy < height; vy += 1) {
                output[vy * width + vx] = column / (safeRadius * 2 + 1);
                var removeY = Math.max(0, vy - safeRadius);
                var addY = Math.min(height - 1, vy + safeRadius + 1);
                column += temp[addY * width + vx] - temp[removeY * width + vx];
            }
        }
        return output;
    }

    function buildTerrainHeightField(channels, structureScores, width, height, options) {
        var total = width * height;
        var sensitivity = getSensitivity(options);
        var smallRadius = sensitivity >= 2.2 ? 2 : 3;
        var largeRadius = Math.max(10, Math.round(Math.min(width, height) / 34));
        var lumaSmall = boxBlurFloat(channels.luma, width, height, smallRadius);
        var lumaLarge = boxBlurFloat(channels.luma, width, height, largeRadius);
        var structureSoft = boxBlurFloat(structureScores, width, height, sensitivity >= 2.2 ? 2 : 1);
        var terrain = new Float32Array(total);
        for (var index = 0; index < total; index += 1) {
            var localRise = lumaSmall[index] - lumaLarge[index];
            var raisedMass = Math.max(0, localRise) * 1.55;
            var carvedMass = Math.max(0, -localRise) * 0.38;
            var broadLight = Math.pow(clamp(lumaLarge[index], 0, 1), 0.86) * 0.36;
            var colorSupport = Math.pow(clamp(channels.saturation[index], 0, 1), 0.72) * structureSoft[index] * 0.16;
            terrain[index] = broadLight + raisedMass + carvedMass + structureSoft[index] * 0.48 + colorSupport;
        }
        terrain = boxBlurFloat(terrain, width, height, sensitivity >= 2.4 ? 2 : 1);
        return finalizeScores(terrain, width, height, Object.assign({}, options || {}, { noSpread: true }));
    }

    function quantiles(values, qs) {
        var sorted = Array.prototype.slice.call(values || []).sort(function (a, b) { return a - b; });
        if (!sorted.length) return (Array.isArray(qs) ? qs : []).map(function () { return 0; });
        return (Array.isArray(qs) ? qs : []).map(function (q) {
            var index = clamp(Math.round((sorted.length - 1) * clamp(q, 0, 1)), 0, sorted.length - 1);
            return sorted[index];
        });
    }

    function quantile(values, q) {
        var result = quantiles(values, [q]);
        return result[0] || 0;
    }

    function finalizeScores(scores, width, height, options) {
        normalizeScores(scores);
        var sensitivity = getSensitivity(options);
        var exponent = 1 + (sensitivity - 1) * 0.72;
        for (var index = 0; index < scores.length; index += 1) {
            scores[index] = 1 - Math.pow(1 - clamp(scores[index], 0, 1), exponent);
        }
        if (!(options && options.noSpread) && sensitivity > 1.15) {
            var radius = sensitivity >= 2.35 ? 2 : 1;
            var blend = clamp(0.2 + (sensitivity - 1) * 0.24, 0.2, 0.62);
            scores = spreadScores(scores, width, height, radius, blend);
        }
        return scores;
    }

    function computeScoreCpu(luma, saturation, width, height, options) {
        var total = width * height;
        var scores = new Float32Array(total);
        for (var y = 0; y < height; y += 1) {
            for (var x = 0; x < width; x += 1) {
                var index = y * width + x;
                var center = luma[index];
                var left = luma[y * width + Math.max(0, x - 1)];
                var right = luma[y * width + Math.min(width - 1, x + 1)];
                var up = luma[Math.max(0, y - 1) * width + x];
                var down = luma[Math.min(height - 1, y + 1) * width + x];
                var ul = luma[Math.max(0, y - 1) * width + Math.max(0, x - 1)];
                var ur = luma[Math.max(0, y - 1) * width + Math.min(width - 1, x + 1)];
                var dl = luma[Math.min(height - 1, y + 1) * width + Math.max(0, x - 1)];
                var dr = luma[Math.min(height - 1, y + 1) * width + Math.min(width - 1, x + 1)];
                var farLeft = luma[y * width + Math.max(0, x - 2)];
                var farRight = luma[y * width + Math.min(width - 1, x + 2)];
                var farUp = luma[Math.max(0, y - 2) * width + x];
                var farDown = luma[Math.min(height - 1, y + 2) * width + x];
                var edge = Math.sqrt(Math.pow(right - left, 2) + Math.pow(down - up, 2));
                var diagonalEdge = Math.sqrt(Math.pow(dr - ul, 2) + Math.pow(dl - ur, 2)) * 0.707;
                var wideEdge = Math.sqrt(Math.pow(farRight - farLeft, 2) + Math.pow(farDown - farUp, 2)) * 0.5;
                var localContrast = (
                    Math.abs(center - left) + Math.abs(center - right) + Math.abs(center - up) + Math.abs(center - down) +
                    Math.abs(center - ul) + Math.abs(center - ur) + Math.abs(center - dl) + Math.abs(center - dr)
                ) * 0.125;
                var highlight = Math.pow(clamp(center, 0, 1), 0.85);
                var shadowStructure = Math.pow(1 - clamp(center, 0, 1), 1.15) * Math.max(edge, localContrast);
                var saturationSupport = saturation[index] * localContrast;
                scores[index] =
                    highlight * 0.24 +
                    edge * 0.88 +
                    diagonalEdge * 0.58 +
                    wideEdge * 0.36 +
                    localContrast * 1.05 +
                    shadowStructure * 0.24 +
                    saturationSupport * 0.18;
            }
        }
        return finalizeScores(scores, width, height, options);
    }

    async function computeScoreWebGpu(luma, width, height, options) {
        if (typeof navigator === 'undefined' || !navigator.gpu) {
            throw new Error('WEBGPU_UNAVAILABLE');
        }
        var adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('WEBGPU_ADAPTER_UNAVAILABLE');
        var device = await adapter.requestDevice();
        var total = width * height;
        var byteLength = total * 4;
        var usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
        var sourceBuffer = device.createBuffer({ size: byteLength, usage: usage });
        var scoreBuffer = device.createBuffer({
            size: byteLength,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
        });
        var readBuffer = device.createBuffer({
            size: byteLength,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
        });
        var paramsBuffer = device.createBuffer({
            size: 8,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        });
        device.queue.writeBuffer(sourceBuffer, 0, luma.buffer, luma.byteOffset, byteLength);
        var params = new Uint32Array([width, height]);
        device.queue.writeBuffer(paramsBuffer, 0, params.buffer);
        var module = device.createShaderModule({
            code: [
                'struct Params { width: u32, height: u32 };',
                '@group(0) @binding(0) var<storage, read> luma: array<f32>;',
                '@group(0) @binding(1) var<storage, read_write> score: array<f32>;',
                '@group(0) @binding(2) var<uniform> params: Params;',
                'fn at(x: i32, y: i32) -> f32 {',
                '  let xx = u32(clamp(x, 0, i32(params.width) - 1));',
                '  let yy = u32(clamp(y, 0, i32(params.height) - 1));',
                '  return luma[yy * params.width + xx];',
                '}',
                '@compute @workgroup_size(8, 8)',
                'fn main(@builtin(global_invocation_id) id: vec3<u32>) {',
                '  if (id.x >= params.width || id.y >= params.height) { return; }',
                '  let x = i32(id.x);',
                '  let y = i32(id.y);',
                '  let i = id.y * params.width + id.x;',
                '  let center = at(x, y);',
                '  let left = at(x - 1, y);',
                '  let right = at(x + 1, y);',
                '  let up = at(x, y - 1);',
                '  let down = at(x, y + 1);',
                '  let ul = at(x - 1, y - 1);',
                '  let ur = at(x + 1, y - 1);',
                '  let dl = at(x - 1, y + 1);',
                '  let dr = at(x + 1, y + 1);',
                '  let farLeft = at(x - 2, y);',
                '  let farRight = at(x + 2, y);',
                '  let farUp = at(x, y - 2);',
                '  let farDown = at(x, y + 2);',
                '  let edge = sqrt((right - left) * (right - left) + (down - up) * (down - up));',
                '  let diagonalEdge = sqrt((dr - ul) * (dr - ul) + (dl - ur) * (dl - ur)) * 0.707;',
                '  let wideEdge = sqrt((farRight - farLeft) * (farRight - farLeft) + (farDown - farUp) * (farDown - farUp)) * 0.5;',
                '  let localContrast = (abs(center - left) + abs(center - right) + abs(center - up) + abs(center - down) + abs(center - ul) + abs(center - ur) + abs(center - dl) + abs(center - dr)) * 0.125;',
                '  let highlight = pow(clamp(center, 0.0, 1.0), 0.85);',
                '  let shadowStructure = pow(1.0 - clamp(center, 0.0, 1.0), 1.15) * max(edge, localContrast);',
                '  score[i] = highlight * 0.24 + edge * 0.88 + diagonalEdge * 0.58 + wideEdge * 0.36 + localContrast * 1.05 + shadowStructure * 0.24;',
                '}'
            ].join('\n')
        });
        var pipeline = device.createComputePipeline({
            layout: 'auto',
            compute: { module: module, entryPoint: 'main' }
        });
        var bindGroup = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
                { binding: 0, resource: { buffer: sourceBuffer } },
                { binding: 1, resource: { buffer: scoreBuffer } },
                { binding: 2, resource: { buffer: paramsBuffer } }
            ]
        });
        var encoder = device.createCommandEncoder();
        var pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
        pass.end();
        encoder.copyBufferToBuffer(scoreBuffer, 0, readBuffer, 0, byteLength);
        device.queue.submit([encoder.finish()]);
        await readBuffer.mapAsync(GPUMapMode.READ);
        var scores = new Float32Array(readBuffer.getMappedRange().slice(0));
        readBuffer.unmap();
        if (device.destroy) device.destroy();
        return finalizeScores(scores, width, height, options);
    }

    function buildRadialPolygon(boundary, maxPoints) {
        var points = Array.isArray(boundary) ? boundary : [];
        if (points.length < 3) return [];
        var centerX = 0;
        var centerY = 0;
        points.forEach(function (point) {
            centerX += point.x;
            centerY += point.y;
        });
        centerX /= points.length;
        centerY /= points.length;
        var binCount = Math.max(24, Math.min(360, Math.round(toNumber(maxPoints, 96) * 2)));
        var bins = new Array(binCount);
        points.forEach(function (point) {
            var dx = point.x - centerX;
            var dy = point.y - centerY;
            var angle = Math.atan2(dy, dx);
            var bin = Math.floor(((angle + Math.PI) / (Math.PI * 2)) * binCount);
            if (bin < 0) bin = 0;
            if (bin >= binCount) bin = binCount - 1;
            var distance = dx * dx + dy * dy;
            if (!bins[bin] || distance > bins[bin].distance) {
                bins[bin] = { x: point.x, y: point.y, distance: distance };
            }
        });
        var polygon = [];
        bins.forEach(function (point) {
            if (point) polygon.push({ x: point.x, y: point.y });
        });
        if (polygon.length < 3) return [];
        return simplifyClosedPolygon(polygon, maxPoints);
    }

    function buildPolygonFromComponent(componentPixels, mark, width, height, maxPoints) {
        var boundary = [];
        var minX = width;
        var minY = height;
        var maxX = 0;
        var maxY = 0;
        componentPixels.forEach(function (pixelIndex) {
            var x = pixelIndex % width;
            var y = Math.floor(pixelIndex / width);
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
            var isBoundary =
                x === 0 || y === 0 || x === width - 1 || y === height - 1 ||
                !mark[pixelIndex - 1] ||
                !mark[pixelIndex + 1] ||
                !mark[pixelIndex - width] ||
                !mark[pixelIndex + width];
            if (isBoundary) {
                boundary.push({
                    x: clamp((x + 0.5) / width, 0, 1),
                    y: clamp((y + 0.5) / height, 0, 1)
                });
            }
        });
        var polygon = boundary.length >= 12 ? buildRadialPolygon(boundary, maxPoints) : [];
        if (polygon.length < 3 && boundary.length >= 3) polygon = convexHull(boundary);
        if (polygon.length < 3) {
            polygon = [
                { x: minX / width, y: minY / height },
                { x: (maxX + 1) / width, y: minY / height },
                { x: (maxX + 1) / width, y: (maxY + 1) / height },
                { x: minX / width, y: (maxY + 1) / height }
            ];
        }
        polygon = simplifyClosedPolygon(polygon, maxPoints);
        return polygon.filter(function (point) {
            return point && isFinite(point.x) && isFinite(point.y);
        }).map(function (point) {
            return {
                x: Math.round(clamp(point.x, 0, 1) * 10000) / 10000,
                y: Math.round(clamp(point.y, 0, 1) * 10000) / 10000
            };
        });
    }

    function collectAreas(scores, width, height, options, config) {
        var settings = config || {};
        var total = width * height;
        var sensitivity = getSensitivity(options);
        var maxAreas = clamp(Math.round(toNumber(options.maxAreas, 12)), 1, 48);
        var maxPoints = clamp(Math.round(toNumber(options.maxPointsPerArea, 96)), 12, 256);
        var groundHeightM = toNumber(options.groundHeightM, 0);
        var maxHeightM = Math.max(0, toNumber(options.maxHeightM, 12));
        var source = String(settings.source || 'structure').trim() || 'structure';
        var minPixelRatio = clamp(toNumber(settings.minPixelRatio, 0.0025) - (sensitivity - 1) * 0.0012, 0.00045, 0.004);
        var minPixels = Math.max(sensitivity >= 2.25 ? 8 : 14, Math.round(total * minPixelRatio));
        var minArea = clamp(toNumber(settings.minArea, 0.0008) - (sensitivity - 1) * 0.00032, 0.00014, 0.002);
        var maxArea = clamp(toNumber(settings.maxArea, 0.92), 0.05, 0.98);
        var visited = new Uint8Array(total);
        var claimed = new Uint8Array(total);
        var mark = new Uint8Array(total);
        var queue = new Int32Array(total);
        var thresholdShift = settings.applySensitivityShift === false ? 0 : (sensitivity - 1) * 0.105;
        var sourceThresholds = Array.isArray(settings.thresholds) && settings.thresholds.length
            ? settings.thresholds
            : [0.76, 0.66, 0.56, 0.48, 0.4];
        var thresholds = sourceThresholds.map(function (threshold) {
            return clamp(threshold - thresholdShift, 0.24, 0.9);
        });
        if (sensitivity >= 2.25) thresholds.push(clamp(0.34 - thresholdShift, 0.2, 0.5));
        var areas = [];
        thresholds.forEach(function (threshold) {
            if (areas.length >= maxAreas) return;
            visited.fill(0);
            for (var start = 0; start < total && areas.length < maxAreas; start += 1) {
                if (visited[start] || claimed[start] || scores[start] < threshold) continue;
                var head = 0;
                var tail = 0;
                var pixels = [];
                var sumScore = 0;
                var sumX = 0;
                var sumY = 0;
                var minX = width;
                var minY = height;
                var maxX = 0;
                var maxY = 0;
                queue[tail] = start;
                tail += 1;
                visited[start] = 1;
                while (head < tail) {
                    var current = queue[head];
                    head += 1;
                    if (claimed[current] || scores[current] < threshold) continue;
                    pixels.push(current);
                    mark[current] = 1;
                    sumScore += scores[current];
                    var x = current % width;
                    var y = Math.floor(current / width);
                    sumX += x;
                    sumY += y;
                    minX = Math.min(minX, x);
                    minY = Math.min(minY, y);
                    maxX = Math.max(maxX, x);
                    maxY = Math.max(maxY, y);
                    for (var dy = -1; dy <= 1; dy += 1) {
                        for (var dx = -1; dx <= 1; dx += 1) {
                            if (!dx && !dy) continue;
                            var nx = x + dx;
                            var ny = y + dy;
                            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                            var neighbor = ny * width + nx;
                            if (visited[neighbor]) continue;
                            visited[neighbor] = 1;
                            queue[tail] = neighbor;
                            tail += 1;
                        }
                    }
                }
                if (pixels.length < minPixels) {
                    pixels.forEach(function (pixel) { mark[pixel] = 0; });
                    continue;
                }
                var polygon = buildPolygonFromComponent(pixels, mark, width, height, maxPoints);
                var normalizedArea = polygonArea(polygon);
                if (polygon.length >= 3 && normalizedArea > minArea && normalizedArea < maxArea) {
                    var meanScore = sumScore / pixels.length;
                    var thresholdRatio = clamp((threshold - 0.24) / 0.66, 0, 1);
                    var heightRatio = source === 'terrain'
                        ? clamp(0.18 + thresholdRatio * 0.72 + meanScore * 0.1, 0, 1)
                        : clamp(0.25 + meanScore * 0.75, 0, 1);
                    var altitudeM = groundHeightM + Math.round(maxHeightM * heightRatio * 2) / 2;
                    var confidence = clamp((source === 'terrain' ? 0.42 : 0.36) + meanScore * 0.42 + Math.min(0.14, pixels.length / total), 0.05, 0.95);
                    var labelPrefix = source === 'terrain' ? 'AI Terrain' : 'AI Structure';
                    areas.push({
                        points: polygon,
                        altitudeM: Math.round(altitudeM * 10) / 10,
                        label: labelPrefix + ' ' + (altitudeM >= 0 ? '+' : '') + (Math.round(altitudeM * 10) / 10) + ' m',
                        confidence: Math.round(confidence * 100) / 100,
                        centroid: {
                            x: Math.round((sumX / pixels.length) / width * 10000) / 10000,
                            y: Math.round((sumY / pixels.length) / height * 10000) / 10000
                        },
                        bounds: {
                            minX: Math.round((minX / width) * 10000) / 10000,
                            minY: Math.round((minY / height) * 10000) / 10000,
                            maxX: Math.round(((maxX + 1) / width) * 10000) / 10000,
                            maxY: Math.round(((maxY + 1) / height) * 10000) / 10000
                        },
                        source: source,
                        threshold: Math.round(threshold * 1000) / 1000,
                        score: Math.round(meanScore * 1000) / 1000,
                        pixelCount: pixels.length
                    });
                    pixels.forEach(function (pixel) { claimed[pixel] = 1; });
                }
                pixels.forEach(function (pixel) { mark[pixel] = 0; });
            }
        });
        return areas.sort(function (a, b) {
            if (b.confidence !== a.confidence) return b.confidence - a.confidence;
            return b.pixelCount - a.pixelCount;
        }).slice(0, maxAreas);
    }

    function makeTerrainThresholds(field, options) {
        var sensitivity = getSensitivity(options);
        var levels = sensitivity >= 2.35
            ? [0.9, 0.8, 0.7, 0.6, 0.5, 0.42]
            : [0.91, 0.8, 0.68, 0.56, 0.46];
        var thresholds = quantiles(field, levels).filter(function (value, index, list) {
            return isFinite(value) && value > 0.12 && (index === 0 || Math.abs(value - list[index - 1]) > 0.025);
        });
        if (thresholds.length < 3) {
            thresholds = [0.74, 0.62, 0.5, 0.4];
        }
        return thresholds;
    }

    function areaCentroidDistance(a, b) {
        var ax = a && a.centroid && a.centroid.x || 0;
        var ay = a && a.centroid && a.centroid.y || 0;
        var bx = b && b.centroid && b.centroid.x || 0;
        var by = b && b.centroid && b.centroid.y || 0;
        var dx = ax - bx;
        var dy = ay - by;
        return Math.sqrt(dx * dx + dy * dy);
    }

    function isDuplicateArea(candidate, existing) {
        var candidateBounds = candidate.bounds || polygonBounds(candidate.points);
        for (var index = 0; index < existing.length; index += 1) {
            var area = existing[index];
            var overlap = boundsOverlapRatio(candidateBounds, area.bounds || polygonBounds(area.points));
            var distance = areaCentroidDistance(candidate, area);
            var altitudeDelta = Math.abs(toNumber(candidate.altitudeM, 0) - toNumber(area.altitudeM, 0));
            if (overlap > 0.78) return true;
            if (overlap > 0.5 && altitudeDelta <= 1.5) return true;
            if (distance < 0.035 && overlap > 0.32 && altitudeDelta <= 2.5) return true;
        }
        return false;
    }

    function mergeAreaSuggestions(primary, secondary, maxAreas) {
        var merged = [];
        function add(area) {
            if (!area || !Array.isArray(area.points) || area.points.length < 3) return;
            if (isDuplicateArea(area, merged)) return;
            merged.push(area);
        }
        (Array.isArray(primary) ? primary : []).forEach(add);
        (Array.isArray(secondary) ? secondary : []).forEach(add);
        return merged.sort(function (a, b) {
            var sourceDelta = (b.source === 'terrain' ? 0.04 : 0) - (a.source === 'terrain' ? 0.04 : 0);
            var scoreDelta = (toNumber(b.confidence, 0) + sourceDelta) - toNumber(a.confidence, 0);
            if (Math.abs(scoreDelta) > 0.0001) return scoreDelta;
            return toNumber(b.pixelCount, 0) - toNumber(a.pixelCount, 0);
        }).slice(0, maxAreas);
    }

    function generateSmartHeightAreas(channels, structureScores, width, height, options) {
        var maxAreas = clamp(Math.round(toNumber(options.maxAreas, 18)), 1, 48);
        var terrainField = buildTerrainHeightField(channels, structureScores, width, height, options);
        var terrainThresholds = makeTerrainThresholds(terrainField, options);
        var terrainAreas = collectAreas(terrainField, width, height, Object.assign({}, options, {
            maxAreas: Math.ceil(maxAreas * 0.85)
        }), {
            source: 'terrain',
            thresholds: terrainThresholds,
            applySensitivityShift: false,
            minPixelRatio: 0.0032,
            minArea: 0.00065,
            maxArea: 0.88
        });
        var structureAreas = collectAreas(structureScores, width, height, Object.assign({}, options, {
            maxAreas: Math.ceil(maxAreas * 0.45)
        }), {
            source: 'structure',
            minPixelRatio: 0.0016,
            minArea: 0.00035,
            maxArea: 0.7
        });
        return mergeAreaSuggestions(terrainAreas, structureAreas, maxAreas);
    }

    async function generateHeightDraft(message) {
        var startedAt = nowMs();
        var warnings = [];
        var pixels = await readInputPixels(message);
        var pixelReadAt = nowMs();
        var channels = buildLuminance(pixels.data, pixels.width, pixels.height);
        var scoreStartedAt = nowMs();
        var backend = 'browser-cpu-lite';
        var scores = null;
        try {
            scores = await computeScoreWebGpu(channels.luma, pixels.width, pixels.height, message || {});
            backend = 'browser-webgpu';
        } catch (error) {
            warnings.push('WebGPU unavailable; CPU fallback used.');
            scores = computeScoreCpu(channels.luma, channels.saturation, pixels.width, pixels.height, message || {});
        }
        var scoreAt = nowMs();
        var areas = generateSmartHeightAreas(channels, scores, pixels.width, pixels.height, message || {});
        var finishedAt = nowMs();
        return {
            backend: backend + '+terrain-v2',
            width: pixels.width,
            height: pixels.height,
            heightAreas: areas,
            timings: {
                totalMs: Math.round(finishedAt - startedAt),
                readPixelsMs: Math.round(pixelReadAt - startedAt),
                scoreMs: Math.round(scoreAt - scoreStartedAt),
                segmentMs: Math.round(finishedAt - scoreAt)
            },
            warnings: warnings
        };
    }

    self.onmessage = function (event) {
        var message = event && event.data || {};
        if (String(message.type || '') !== 'generate-height-draft') return;
        var requestId = String(message.requestId || '');
        generateHeightDraft(message).then(function (result) {
            self.postMessage({
                type: 'height-draft-result',
                requestId: requestId,
                result: result
            });
        }).catch(function (error) {
            self.postMessage({
                type: 'height-draft-error',
                requestId: requestId,
                error: String(error && error.message || error || 'HEIGHT_ANALYSIS_FAILED')
            });
        });
    };
})();
