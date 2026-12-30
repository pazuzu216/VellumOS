(function () {
    'use strict';

    var currentSourceKey = '';
    var rawDepthMap = null;
    var imageMap = null;
    var depthFeatureSupportCache = Object.create(null);
    var depthIntegralCache = null;

    function toNumber(value, fallback) {
        var number = Number(value);
        return Number.isFinite(number) ? number : fallback;
    }

    function clamp(value, min, max) {
        return Math.min(max, Math.max(min, value));
    }

    function getRawDepthValue(index) {
        var data = rawDepthMap && rawDepthMap.data;
        if (!data || index < 0 || index >= data.length) return 0;
        return clamp(toNumber(data[index], 0) / 255, 0, 1);
    }

    function getImageFeature(index) {
        if (!imageMap || !imageMap.data || index < 0) {
            return { r: 0, g: 0, b: 0, luma: 0, sat: 0 };
        }
        var offset = index * 4;
        if (offset + 2 >= imageMap.data.length) return { r: 0, g: 0, b: 0, luma: 0, sat: 0 };
        var r = imageMap.data[offset] / 255;
        var g = imageMap.data[offset + 1] / 255;
        var b = imageMap.data[offset + 2] / 255;
        var max = Math.max(r, g, b);
        var min = Math.min(r, g, b);
        return {
            r: r,
            g: g,
            b: b,
            luma: r * 0.299 + g * 0.587 + b * 0.114,
            sat: max <= 0 ? 0 : (max - min) / max
        };
    }

    function getFeature(index) {
        var image = getImageFeature(index);
        return {
            depth: getRawDepthValue(index),
            r: image.r,
            g: image.g,
            b: image.b,
            luma: image.luma,
            sat: image.sat
        };
    }

    function getBoundaryCost(fromIndex, toIndex) {
        var a = getFeature(fromIndex);
        var b = getFeature(toIndex);
        var colorDelta = imageMap ? Math.sqrt(
            Math.pow(a.r - b.r, 2) +
            Math.pow(a.g - b.g, 2) +
            Math.pow(a.b - b.b, 2)
        ) : 0;
        return {
            depth: Math.abs(a.depth - b.depth),
            color: colorDelta,
            luma: Math.abs(a.luma - b.luma)
        };
    }

    function countMaskPixels(mask) {
        var total = 0;
        if (!mask) return total;
        for (var index = 0; index < mask.length; index += 1) {
            if (mask[index]) total += 1;
        }
        return total;
    }

    function getHoleProfile(pixels, boundaryPixels) {
        function profile(list) {
            var acc = { count: 0, depth: 0, r: 0, g: 0, b: 0, luma: 0, sat: 0 };
            var sourceList = Array.isArray(list) ? list : [];
            var stride = Math.max(1, Math.ceil(sourceList.length / 768));
            for (var index = 0; index < sourceList.length; index += stride) {
                var pixel = sourceList[index];
                var image = getImageFeature(pixel);
                acc.count += 1;
                acc.depth += getRawDepthValue(pixel);
                acc.r += image.r;
                acc.g += image.g;
                acc.b += image.b;
                acc.luma += image.luma;
                acc.sat += image.sat;
            }
            if (!acc.count) return null;
            acc.depth /= acc.count;
            acc.r /= acc.count;
            acc.g /= acc.count;
            acc.b /= acc.count;
            acc.luma /= acc.count;
            acc.sat /= acc.count;
            return acc;
        }
        return {
            hole: profile(pixels),
            boundary: profile(boundaryPixels),
            hasImage: !!(imageMap && imageMap.data)
        };
    }

    function shouldFillHole(holePixels, boundaryPixels, maskPixelCount, totalPixels, tolerance) {
        var size = Array.isArray(holePixels) ? holePixels.length : 0;
        if (!size || !Array.isArray(boundaryPixels) || !boundaryPixels.length) return false;
        var depthTolerance = clamp(toNumber(tolerance, 0.026), 0.0005, 0.5);
        var tinyLimit = Math.max(8, Math.round(totalPixels * 0.00016));
        if (size <= tinyLimit) return true;
        var softLimit = Math.max(40, Math.round(Math.min(totalPixels * 0.0065, Math.max(1, maskPixelCount) * 0.16)));
        if (size > softLimit) return false;
        var profile = getHoleProfile(holePixels, boundaryPixels);
        if (!profile.hole || !profile.boundary) return false;
        var depthDelta = Math.abs(profile.hole.depth - profile.boundary.depth);
        var lumaDelta = Math.abs(profile.hole.luma - profile.boundary.luma);
        var satDelta = Math.abs(profile.hole.sat - profile.boundary.sat);
        var rgbDelta = profile.hasImage ? Math.sqrt(
            Math.pow(profile.hole.r - profile.boundary.r, 2) +
            Math.pow(profile.hole.g - profile.boundary.g, 2) +
            Math.pow(profile.hole.b - profile.boundary.b, 2)
        ) : 0;
        return depthDelta <= Math.max(0.026, depthTolerance * 1.55) &&
            lumaDelta <= Math.max(0.12, depthTolerance * 2.4) &&
            rgbDelta <= Math.max(0.18, depthTolerance * 3.4) &&
            satDelta <= 0.28;
    }

    function repairMaskHoles(mask, tolerance) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        if (!(mask instanceof Uint8Array) || mask.length !== total) {
            return { mask: mask, filledHoleCount: 0, filledHolePixels: 0 };
        }
        var outside = new Uint8Array(total);
        var queue = new Int32Array(total);
        var head = 0;
        var tail = 0;
        function enqueue(index) {
            if (index < 0 || index >= total || mask[index] || outside[index]) return;
            outside[index] = 1;
            queue[tail] = index;
            tail += 1;
        }
        for (var x = 0; x < width; x += 1) {
            enqueue(x);
            enqueue((height - 1) * width + x);
        }
        for (var y = 0; y < height; y += 1) {
            enqueue(y * width);
            enqueue(y * width + width - 1);
        }
        while (head < tail) {
            var current = queue[head];
            head += 1;
            var cx = current % width;
            var cy = Math.floor(current / width);
            if (cx > 0) enqueue(current - 1);
            if (cx < width - 1) enqueue(current + 1);
            if (cy > 0) enqueue(current - width);
            if (cy < height - 1) enqueue(current + width);
        }
        var result = new Uint8Array(mask);
        var visited = new Uint8Array(total);
        var maskPixelCount = countMaskPixels(mask);
        var filledHoleCount = 0;
        var filledHolePixels = 0;
        for (var start = 0; start < total; start += 1) {
            if (mask[start] || outside[start] || visited[start]) continue;
            var stack = [start];
            var pixels = [];
            var boundaryMap = Object.create(null);
            var boundaryPixels = [];
            visited[start] = 1;
            while (stack.length) {
                var index = stack.pop();
                pixels.push(index);
                var px = index % width;
                var py = Math.floor(index / width);
                var neighbors = [
                    px > 0 ? index - 1 : -1,
                    px < width - 1 ? index + 1 : -1,
                    py > 0 ? index - width : -1,
                    py < height - 1 ? index + width : -1
                ];
                for (var n = 0; n < neighbors.length; n += 1) {
                    var next = neighbors[n];
                    if (next < 0) continue;
                    if (mask[next]) {
                        if (!boundaryMap[next]) {
                            boundaryMap[next] = 1;
                            boundaryPixels.push(next);
                        }
                    } else if (!outside[next] && !visited[next]) {
                        visited[next] = 1;
                        stack.push(next);
                    }
                }
            }
            if (!shouldFillHole(pixels, boundaryPixels, maskPixelCount, total, tolerance)) continue;
            for (var fill = 0; fill < pixels.length; fill += 1) {
                var fillIndex = pixels[fill];
                if (!result[fillIndex]) {
                    result[fillIndex] = 1;
                    filledHolePixels += 1;
                }
            }
            filledHoleCount += 1;
        }
        return { mask: result, filledHoleCount: filledHoleCount, filledHolePixels: filledHolePixels };
    }

    function getCandidateStats(mask, seedIndex, tolerance) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var minX = width;
        var minY = height;
        var maxX = 0;
        var maxY = 0;
        var depthLow = 1;
        var depthHigh = 0;
        var boundaryCount = 0;
        var boundaryScore = 0;
        var pixels = 0;
        var sumX = 0;
        var sumY = 0;
        var sumXX = 0;
        var sumYY = 0;
        var sumXY = 0;
        for (var index = 0; index < mask.length; index += 1) {
            if (!mask[index]) continue;
            pixels += 1;
            var x = index % width;
            var y = Math.floor(index / width);
            sumX += x;
            sumY += y;
            sumXX += x * x;
            sumYY += y * y;
            sumXY += x * y;
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
            var depth = getRawDepthValue(index);
            depthLow = Math.min(depthLow, depth);
            depthHigh = Math.max(depthHigh, depth);
            var neighbors = [
                x > 0 ? index - 1 : -1,
                x < width - 1 ? index + 1 : -1,
                y > 0 ? index - width : -1,
                y < height - 1 ? index + width : -1
            ];
            for (var n = 0; n < neighbors.length; n += 1) {
                var next = neighbors[n];
                if (next < 0 || mask[next]) continue;
                boundaryCount += 1;
                var cost = getBoundaryCost(index, next);
                boundaryScore += cost.depth * 3.8 + cost.color * 0.82 + cost.luma * 0.95;
            }
        }
        var edgeTouch = pixels ? (minX <= 0 ? 1 : 0) + (maxX >= width - 1 ? 1 : 0) + (minY <= 0 ? 1 : 0) + (maxY >= height - 1 ? 1 : 0) : 0;
        var areaRatio = pixels / Math.max(1, width * height);
        var avgBoundary = boundaryCount ? boundaryScore / boundaryCount : 0;
        var boundarySupport = clamp(avgBoundary / Math.max(0.018, toNumber(tolerance, 0.02) * 1.45), 0, 1);
        var boxW = pixels ? Math.max(1, maxX - minX + 1) : 1;
        var boxH = pixels ? Math.max(1, maxY - minY + 1) : 1;
        var bboxAspect = Math.max(boxW / boxH, boxH / boxW);
        var fillRatio = pixels ? pixels / Math.max(1, boxW * boxH) : 0;
        var elongation = bboxAspect;
        var estimatedWidthPx = Math.sqrt(Math.max(1, pixels));
        if (pixels > 1) {
            var meanX = sumX / pixels;
            var meanY = sumY / pixels;
            var covXX = Math.max(0, sumXX / pixels - meanX * meanX);
            var covYY = Math.max(0, sumYY / pixels - meanY * meanY);
            var covXY = sumXY / pixels - meanX * meanY;
            var trace = covXX + covYY;
            var determinantPart = Math.sqrt(Math.max(0, Math.pow(covXX - covYY, 2) + 4 * covXY * covXY));
            var major = Math.max(0.001, (trace + determinantPart) / 2);
            var minor = Math.max(0.001, (trace - determinantPart) / 2);
            elongation = Math.max(elongation, Math.sqrt(major / minor));
            var majorLength = Math.max(1, Math.sqrt(12 * major));
            estimatedWidthPx = pixels / majorLength;
        }
        return {
            pixelCount: pixels,
            areaRatio: areaRatio,
            boxWidth: boxW,
            boxHeight: boxH,
            bboxAspect: bboxAspect,
            fillRatio: fillRatio,
            elongation: elongation,
            estimatedWidthPx: estimatedWidthPx,
            edgeTouchCount: edgeTouch,
            minX: pixels ? minX : 0,
            minY: pixels ? minY : 0,
            maxX: pixels ? maxX : 0,
            maxY: pixels ? maxY : 0,
            backgroundRisk: areaRatio > 0.46 || (edgeTouch >= 2 && areaRatio > 0.16) || (edgeTouch >= 3 && areaRatio > 0.035),
            seedIndex: Math.max(0, Math.round(toNumber(seedIndex, 0))),
            depthLow: pixels ? depthLow : 0,
            depthHigh: pixels ? depthHigh : 0,
            tolerance: toNumber(tolerance, 0),
            boundarySupport: boundarySupport,
            stability: 0,
            score: 0
        };
    }

    function getLinearSupport(stats) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var minDim = Math.min(width, height);
        var elongation = Math.max(1, toNumber(stats && stats.elongation, 1));
        var estimatedWidth = Math.max(1, toNumber(stats && stats.estimatedWidthPx, 1));
        var areaRatio = clamp(toNumber(stats && stats.areaRatio, 0), 0, 1);
        var fillRatio = clamp(toNumber(stats && stats.fillRatio, 0), 0, 1);
        var boundarySupport = clamp(toNumber(stats && stats.boundarySupport, 0), 0, 1);
        var sideSupport = clamp(toNumber(stats && stats.linearSideSupport, 0) / 0.026, 0, 1);
        var seedLinearity = clamp(toNumber(stats && stats.linearSeedLinearity, 0), 0, 1);
        var edgeTouch = Math.max(0, Math.round(toNumber(stats && stats.edgeTouchCount, 0)));
        var elongationScore = clamp((elongation - 1.45) / 4.25, 0, 1);
        var maxUsefulWidth = Math.max(5, minDim * 0.13);
        var widthScore = estimatedWidth <= maxUsefulWidth
            ? 1
            : clamp(1 - (estimatedWidth - maxUsefulWidth) / Math.max(1, maxUsefulWidth * 1.2), 0, 1);
        var thinFillScore = clamp((0.82 - fillRatio) / 0.56, 0, 1);
        var areaPenalty = areaRatio > 0.22 ? clamp((areaRatio - 0.22) / 0.22, 0, 1) : 0;
        var edgePenalty = edgeTouch >= 3
            ? (boundarySupport > 0.58 ? 0.08 : 0.18)
            : edgeTouch >= 2 && areaRatio > 0.12 ? 0.1 : 0;
        return clamp(
            elongationScore * 0.34 +
            widthScore * 0.18 +
            thinFillScore * 0.12 +
            boundarySupport * 0.22 +
            sideSupport * 0.08 -
            (seedLinearity ? 0 : 0.08) +
            seedLinearity * 0.06 -
            areaPenalty -
            edgePenalty,
            0,
            1
        );
    }

    function isLinearStructureStats(stats) {
        if (!stats || !stats.pixelCount) return false;
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var minDim = Math.min(width, height);
        var support = getLinearSupport(stats);
        var elongation = toNumber(stats.elongation, 1);
        var estimatedWidth = toNumber(stats.estimatedWidthPx, minDim);
        var areaRatio = toNumber(stats.areaRatio, 0);
        var boundarySupport = toNumber(stats.boundarySupport, 0);
        var seedLinearity = toNumber(stats.linearSeedLinearity, 0);
        var seedRunLength = toNumber(stats.linearSeedRunLength, 0);
        var seedDominance = toNumber(stats.linearSeedDominance, 1);
        if (seedLinearity > 0 && seedLinearity < 0.24) return false;
        if (seedRunLength > 0 && seedRunLength < 7) return false;
        if (seedDominance > 0 && seedDominance < 1.05 && seedRunLength < 13) return false;
        if (support < 0.36) return false;
        if (elongation < 1.65 && toNumber(stats.bboxAspect, 1) < 2.1) return false;
        if (estimatedWidth > Math.max(7, minDim * 0.2)) return false;
        if (areaRatio > 0.32) return false;
        if (stats.edgeTouchCount >= 3 && areaRatio > 0.055 && boundarySupport < 0.52) return false;
        if (stats.edgeTouchCount >= 2 && areaRatio > 0.17 && support < 0.56) return false;
        if (toNumber(stats.fillRatio, 0) > 0.78 && elongation < 2.35 && toNumber(stats.bboxAspect, 1) < 2.6) return false;
        return true;
    }

    function shouldPruneSurfaceMaskLeaks(stats) {
        if (!stats || !stats.pixelCount) return false;
        if (stats.pixelCount < 36) return false;
        if (toNumber(stats.areaRatio, 0) > 0.42) return false;
        return toNumber(stats.bboxAspect, 1) >= 2.2 ||
            toNumber(stats.elongation, 1) >= 2.45 ||
            toNumber(stats.fillRatio, 1) <= 0.54 ||
            (toNumber(stats.edgeTouchCount, 0) > 0 && toNumber(stats.fillRatio, 1) <= 0.68);
    }

    function pruneSurfaceMaskLeaks(mask, seedIndex, tolerance, existingStats) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        if (!(mask instanceof Uint8Array) || mask.length !== total) {
            return { mask: mask, prunedPixels: 0 };
        }
        var stats = existingStats || getCandidateStats(mask, seedIndex, tolerance);
        if (!shouldPruneSurfaceMaskLeaks(stats)) {
            return { mask: mask, prunedPixels: 0 };
        }
        var minX = Math.max(0, toNumber(stats.minX, 0) - 2);
        var minY = Math.max(0, toNumber(stats.minY, 0) - 2);
        var maxX = Math.min(width - 1, toNumber(stats.maxX, width - 1) + 2);
        var maxY = Math.min(height - 1, toNumber(stats.maxY, height - 1) + 2);
        var erosionPasses = stats.pixelCount > 170 && toNumber(stats.estimatedWidthPx, 0) >= 7 ? 2 : 1;
        var current = new Uint8Array(mask);
        for (var pass = 0; pass < erosionPasses; pass += 1) {
            var eroded = new Uint8Array(total);
            for (var y = minY; y <= maxY; y += 1) {
                for (var x = minX; x <= maxX; x += 1) {
                    var index = y * width + x;
                    if (!current[index]) continue;
                    var orthogonal = 0;
                    var diagonal = 0;
                    var left = x > 0 ? index - 1 : -1;
                    var right = x < width - 1 ? index + 1 : -1;
                    var up = y > 0 ? index - width : -1;
                    var down = y < height - 1 ? index + width : -1;
                    if (left >= 0 && current[left]) orthogonal += 1;
                    if (right >= 0 && current[right]) orthogonal += 1;
                    if (up >= 0 && current[up]) orthogonal += 1;
                    if (down >= 0 && current[down]) orthogonal += 1;
                    if (x > 0 && y > 0 && current[index - width - 1]) diagonal += 1;
                    if (x < width - 1 && y > 0 && current[index - width + 1]) diagonal += 1;
                    if (x > 0 && y < height - 1 && current[index + width - 1]) diagonal += 1;
                    if (x < width - 1 && y < height - 1 && current[index + width + 1]) diagonal += 1;
                    if (orthogonal >= 4 || (orthogonal >= 3 && diagonal >= 2)) eroded[index] = 1;
                }
            }
            if (!countMaskPixels(eroded)) break;
            current = eroded;
        }
        var coreCount = countMaskPixels(current);
        if (!coreCount || coreCount < Math.max(5, stats.pixelCount * 0.18)) {
            return { mask: mask, prunedPixels: 0 };
        }
        var coreSeed = current[seedIndex] ? seedIndex : -1;
        if (coreSeed < 0) {
            var seedX = seedIndex % width;
            var seedY = Math.floor(seedIndex / width);
            var bestDistance = Infinity;
            for (var coreIndex = 0; coreIndex < total; coreIndex += 1) {
                if (!current[coreIndex]) continue;
                var cx = coreIndex % width;
                var cy = Math.floor(coreIndex / width);
                var distance = Math.abs(cx - seedX) + Math.abs(cy - seedY);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    coreSeed = coreIndex;
                }
            }
        }
        if (coreSeed < 0) return { mask: mask, prunedPixels: 0 };
        var opened = current;
        for (var grow = 0; grow < erosionPasses; grow += 1) {
            var dilated = new Uint8Array(opened);
            for (var dy = minY; dy <= maxY; dy += 1) {
                for (var dx = minX; dx <= maxX; dx += 1) {
                    var pixel = dy * width + dx;
                    if (dilated[pixel] || !mask[pixel]) continue;
                    var touches = false;
                    for (var oy = -1; oy <= 1 && !touches; oy += 1) {
                        for (var ox = -1; ox <= 1; ox += 1) {
                            if (!ox && !oy) continue;
                            var nx = dx + ox;
                            var ny = dy + oy;
                            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
                            if (opened[ny * width + nx]) {
                                touches = true;
                                break;
                            }
                        }
                    }
                    if (touches) dilated[pixel] = 1;
                }
            }
            opened = dilated;
        }
        var connected = keepSeedConnectedPixels(opened, opened[coreSeed] ? coreSeed : seedIndex);
        if (!connected) return { mask: mask, prunedPixels: 0 };
        var openedCount = countMaskPixels(connected);
        if (openedCount < Math.max(5, stats.pixelCount * 0.52)) {
            return { mask: mask, prunedPixels: 0 };
        }
        var prunedPixels = Math.max(0, stats.pixelCount - openedCount);
        if (!prunedPixels || prunedPixels > stats.pixelCount * 0.42) {
            return { mask: mask, prunedPixels: 0 };
        }
        var repaired = repairMaskHoles(connected, tolerance);
        var finalMask = repaired && repaired.mask instanceof Uint8Array ? repaired.mask : connected;
        var finalCount = countMaskPixels(finalMask);
        if (finalCount < Math.max(5, stats.pixelCount * 0.52) || finalCount > stats.pixelCount * 1.04) {
            return { mask: mask, prunedPixels: 0 };
        }
        return {
            mask: finalMask,
            prunedPixels: Math.max(0, stats.pixelCount - finalCount)
        };
    }

    function collectComponent(seedPixel, tolerance, range) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var data = rawDepthMap && rawDepthMap.data;
        if (!data || data.length < total || !seedPixel) return null;
        var sx = clamp(Math.round(toNumber(seedPixel.x, 0)), 0, width - 1);
        var sy = clamp(Math.round(toNumber(seedPixel.y, 0)), 0, height - 1);
        var seedIndex = sy * width + sx;
        var seedDepth = getRawDepthValue(seedIndex);
        var minTolerance = Math.max(0.0005, toNumber(range && range.min, 0.002));
        var maxTolerance = Math.max(minTolerance, toNumber(range && range.max, 0.25));
        var depthTolerance = clamp(toNumber(tolerance, 0.02), minTolerance, maxTolerance);
        var lowRange = minTolerance < 0.001;
        var wideRange = maxTolerance > 0.25;
        var depthStepLimit = clamp((lowRange ? 0.004 : 0.009) + depthTolerance * 0.82, lowRange ? 0.004 : 0.009, wideRange ? 0.16 : 0.085);
        var hardGradientLimit = clamp((lowRange ? 0.01 : 0.018) + depthTolerance * 1.45, lowRange ? 0.01 : 0.018, wideRange ? 0.32 : 0.18);
        var colorBarrierLimit = clamp(0.26 + depthTolerance * 1.9, 0.26, 0.72);
        var lumaBarrierLimit = clamp(0.13 + depthTolerance * 1.35, 0.13, 0.44);
        var visited = new Uint8Array(total);
        var mask = new Uint8Array(total);
        var queue = new Int32Array(total);
        var head = 0;
        var tail = 0;
        visited[seedIndex] = 1;
        queue[tail] = seedIndex;
        tail += 1;
        while (head < tail) {
            var index = queue[head];
            head += 1;
            mask[index] = 1;
            var x = index % width;
            var y = Math.floor(index / width);
            var neighbors = [
                x > 0 ? index - 1 : -1,
                x < width - 1 ? index + 1 : -1,
                y > 0 ? index - width : -1,
                y < height - 1 ? index + width : -1
            ];
            for (var n = 0; n < neighbors.length; n += 1) {
                var next = neighbors[n];
                if (next < 0 || visited[next]) continue;
                var nextDepth = getRawDepthValue(next);
                var seedDelta = Math.abs(nextDepth - seedDepth);
                if (seedDelta > depthTolerance) continue;
                var cost = getBoundaryCost(index, next);
                if (cost.depth > hardGradientLimit) continue;
                if (cost.depth > depthStepLimit && seedDelta > depthTolerance * 0.54) continue;
                if (imageMap && cost.color > colorBarrierLimit && cost.depth > depthStepLimit * 0.42) continue;
                if (imageMap && cost.luma > lumaBarrierLimit && cost.depth > depthStepLimit * 0.55) continue;
                visited[next] = 1;
                queue[tail] = next;
                tail += 1;
                if (tail >= total) break;
            }
        }
        var repaired = repairMaskHoles(mask, depthTolerance);
        var finalMask = repaired && repaired.mask instanceof Uint8Array ? repaired.mask : mask;
        var stats = getCandidateStats(finalMask, seedIndex, depthTolerance);
        stats.filledHolePixels = Math.max(0, Math.round(toNumber(repaired && repaired.filledHolePixels, 0)));
        var pruned = pruneSurfaceMaskLeaks(finalMask, seedIndex, depthTolerance, stats);
        if (pruned && pruned.mask instanceof Uint8Array && pruned.mask !== finalMask && pruned.prunedPixels > 0) {
            finalMask = pruned.mask;
            stats = getCandidateStats(finalMask, seedIndex, depthTolerance);
            stats.filledHolePixels = Math.max(0, Math.round(toNumber(repaired && repaired.filledHolePixels, 0)));
            stats.prunedLeakPixels = Math.max(0, Math.round(toNumber(pruned.prunedPixels, 0)));
        }
        if (!stats.pixelCount) return null;
        return {
            mask: finalMask,
            pixelCount: stats.pixelCount,
            depthLow: stats.depthLow,
            depthHigh: stats.depthHigh,
            tolerance: depthTolerance,
            stability: 0,
            boundarySupport: stats.boundarySupport,
            score: 0,
            candidateKind: 'surface',
            backgroundRisk: stats.backgroundRisk,
            edgeTouchCount: stats.edgeTouchCount,
            stats: stats
        };
    }

    function getMaskOverlap(a, b) {
        if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return 0;
        var intersection = 0;
        var union = 0;
        for (var index = 0; index < a.length; index += 1) {
            var av = a[index] ? 1 : 0;
            var bv = b[index] ? 1 : 0;
            if (av && bv) intersection += 1;
            if (av || bv) union += 1;
        }
        return union ? intersection / union : 0;
    }

    function finalizeCandidates(collected, baseTolerance, range) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var minPixels = Math.max(5, Math.round(total * 0.000012));
        var filtered = [];
        (Array.isArray(collected) ? collected : []).forEach(function (candidate) {
            if (!candidate || candidate.pixelCount < minPixels || !(candidate.mask instanceof Uint8Array) || candidate.mask.length !== total) return;
            if (!candidate.stats) candidate.stats = getCandidateStats(candidate.mask, 0, candidate.tolerance);
            candidate.candidateKind = String(candidate.candidateKind || candidate.stats.candidateKind || 'surface').trim() === 'linear' ? 'linear' : 'surface';
            candidate.stats.candidateKind = candidate.candidateKind;
            if (candidate.candidateKind === 'linear') {
                candidate.stats.linearSeedLinearity = clamp(toNumber(candidate.stats.linearSeedLinearity, candidate.linearSeedLinearity || 0), 0, 1);
                candidate.stats.linearSeedRunLength = Math.max(0, toNumber(candidate.stats.linearSeedRunLength, candidate.linearSeedRunLength || 0));
                candidate.stats.linearSeedDominance = Math.max(0, toNumber(candidate.stats.linearSeedDominance, candidate.linearSeedDominance || 0));
                candidate.stats.linearSupport = clamp(toNumber(candidate.stats.linearSupport, getLinearSupport(candidate.stats)), 0, 1);
                if (candidate.stats.areaRatio > 0.34) return;
                if (candidate.stats.edgeTouchCount >= 3 && candidate.stats.areaRatio > 0.095 && candidate.stats.linearSupport < 0.54) return;
            } else {
                if (candidate.stats.areaRatio > 0.68) return;
                if (candidate.stats.edgeTouchCount >= 3 && candidate.stats.areaRatio > 0.055) return;
            }
            candidate.pixelCount = Math.max(0, Math.round(toNumber(candidate.pixelCount, candidate.stats.pixelCount)));
            candidate.depthLow = clamp(toNumber(candidate.depthLow, candidate.stats.depthLow), 0, 1);
            candidate.depthHigh = clamp(toNumber(candidate.depthHigh, candidate.stats.depthHigh), 0, 1);
            candidate.tolerance = toNumber(candidate.tolerance, candidate.stats.tolerance);
            candidate.boundarySupport = clamp(toNumber(candidate.boundarySupport, candidate.stats.boundarySupport), 0, 1);
            candidate.backgroundRisk = candidate.backgroundRisk === true || candidate.stats.backgroundRisk === true;
            candidate.edgeTouchCount = Math.max(0, Math.round(toNumber(candidate.edgeTouchCount, candidate.stats.edgeTouchCount)));
            candidate.elongation = Math.max(1, toNumber(candidate.elongation, candidate.stats.elongation));
            candidate.estimatedWidthPx = Math.max(1, toNumber(candidate.estimatedWidthPx, candidate.stats.estimatedWidthPx));
            candidate.linearSupport = clamp(toNumber(candidate.linearSupport, candidate.stats.linearSupport), 0, 1);
            candidate.linearSeedLinearity = clamp(toNumber(candidate.linearSeedLinearity, candidate.stats.linearSeedLinearity), 0, 1);
            candidate.linearSeedRunLength = Math.max(0, toNumber(candidate.linearSeedRunLength, candidate.stats.linearSeedRunLength));
            candidate.linearSeedDominance = Math.max(0, toNumber(candidate.linearSeedDominance, candidate.stats.linearSeedDominance));
            if (candidate.candidateKind === 'linear') {
                if (!isLinearStructureStats(candidate.stats)) return;
                candidate.backgroundRisk = candidate.backgroundRisk && candidate.linearSupport < 0.68;
            }
            filtered.push(candidate);
        });
        if (!filtered.length) return { candidates: [], selectedIndex: -1 };
        filtered.sort(function (a, b) { return a.tolerance - b.tolerance; });
        filtered.forEach(function (candidate, index) {
            var prev = index > 0 ? getMaskOverlap(candidate.mask, filtered[index - 1].mask) : 0;
            var next = index < filtered.length - 1 ? getMaskOverlap(candidate.mask, filtered[index + 1].mask) : 0;
            candidate.stability = Math.max(prev, next);
            candidate.stats.stability = candidate.stability;
            var sizePenalty = candidate.stats.areaRatio > 0.28 ? (candidate.stats.areaRatio - 0.28) * 1.35 : 0;
            var tinyPenalty = candidate.pixelCount < minPixels * 2 ? 0.16 : 0;
            var backgroundPenalty = candidate.backgroundRisk ? 0.32 : 0;
            if (candidate.candidateKind === 'linear') {
                var linearPenalty = candidate.stats.areaRatio > 0.24 ? (candidate.stats.areaRatio - 0.24) * 1.05 : 0;
                candidate.score = clamp(candidate.linearSupport * 0.6 + candidate.boundarySupport * 0.2 + candidate.stability * 0.14 + 0.1 - tinyPenalty * 0.6 - backgroundPenalty * 0.62 - linearPenalty, 0, 1);
            } else {
                candidate.score = clamp(candidate.stability * 0.52 + candidate.boundarySupport * 0.36 + 0.16 - sizePenalty - tinyPenalty - backgroundPenalty, 0, 1);
            }
            candidate.stats.score = candidate.score;
        });
        var deduped = [];
        filtered.forEach(function (candidate) {
            var replaced = false;
            for (var index = 0; index < deduped.length; index += 1) {
                var overlap = getMaskOverlap(candidate.mask, deduped[index].mask);
                if (overlap < 0.955) continue;
                if (candidate.score > deduped[index].score) deduped[index] = candidate;
                replaced = true;
                break;
            }
            if (!replaced) deduped.push(candidate);
        });
        deduped.sort(function (a, b) { return a.pixelCount - b.pixelCount; });
        if (range && range.preferTolerance) {
            var preferredTolerance = clamp(toNumber(baseTolerance, toNumber(range.defaultValue, 0.055)), toNumber(range.min, 0.0005), toNumber(range.max, 0.5));
            var preferredIndex = -1;
            var preferredDelta = Infinity;
            deduped.forEach(function (candidate, index) {
                if (candidate.candidateKind === 'linear') return;
                var delta = Math.abs(toNumber(candidate.tolerance, 0) - preferredTolerance);
                if (delta < preferredDelta || (delta === preferredDelta && (preferredIndex < 0 || toNumber(candidate.pixelCount, 0) > toNumber(deduped[preferredIndex] && deduped[preferredIndex].pixelCount, 0)))) {
                    preferredDelta = delta;
                    preferredIndex = index;
                }
            });
            if (preferredIndex < 0) preferredIndex = 0;
            var preferredScore = toNumber(deduped[preferredIndex] && deduped[preferredIndex].score, 0);
            deduped.forEach(function (candidate, index) {
                if (candidate.candidateKind !== 'linear') return;
                var candidateScore = toNumber(candidate.score, 0);
                var current = deduped[preferredIndex];
                var currentPixels = Math.max(1, toNumber(current && current.pixelCount, 1));
                var lineSupport = toNumber(candidate.linearSupport, 0);
                var clearlyBetter = candidateScore >= preferredScore + 0.08;
                var saferBackground = current && current.backgroundRisk && !candidate.backgroundRisk && candidateScore >= preferredScore - 0.04;
                var longerUsefulMask = lineSupport >= 0.5 && candidateScore >= preferredScore - 0.04 && toNumber(candidate.pixelCount, 0) >= currentPixels * 1.35;
                if (!clearlyBetter && !saferBackground && !longerUsefulMask) return;
                if (lineSupport < 0.46) return;
                var delta = Math.abs(toNumber(candidate.tolerance, 0) - preferredTolerance);
                if (delta <= Math.max(preferredDelta, 0.08)) {
                    preferredIndex = index;
                    preferredDelta = delta;
                    preferredScore = candidateScore;
                }
            });
            return { candidates: deduped, selectedIndex: preferredIndex };
        }
        var bestIndex = 0;
        var bestScore = -1;
        deduped.forEach(function (candidate, index) {
            if (candidate.score > bestScore) {
                bestScore = candidate.score;
                bestIndex = index;
            }
        });
        return { candidates: deduped, selectedIndex: bestIndex };
    }

    function pushHeap(heapIndexes, heapCosts, pixel, cost) {
        var index = heapIndexes.length;
        heapIndexes.push(pixel);
        heapCosts.push(cost);
        while (index > 0) {
            var parent = (index - 1) >> 1;
            if (heapCosts[parent] <= cost) break;
            heapIndexes[index] = heapIndexes[parent];
            heapCosts[index] = heapCosts[parent];
            index = parent;
        }
        heapIndexes[index] = pixel;
        heapCosts[index] = cost;
    }

    function popHeap(heapIndexes, heapCosts) {
        if (!heapIndexes.length) return null;
        var pixel = heapIndexes[0];
        var cost = heapCosts[0];
        var lastPixel = heapIndexes.pop();
        var lastCost = heapCosts.pop();
        if (heapIndexes.length) {
            var index = 0;
            while (true) {
                var left = index * 2 + 1;
                var right = left + 1;
                if (left >= heapIndexes.length) break;
                var child = right < heapIndexes.length && heapCosts[right] < heapCosts[left] ? right : left;
                if (heapCosts[child] >= lastCost) break;
                heapIndexes[index] = heapIndexes[child];
                heapCosts[index] = heapCosts[child];
                index = child;
            }
            heapIndexes[index] = lastPixel;
            heapCosts[index] = lastCost;
        }
        return { pixel: pixel, cost: cost };
    }

    function getRequiredToleranceForMove(fromIndex, toIndex, seedDepth, range) {
        var minTolerance = Math.max(0.0005, toNumber(range && range.min, 0.002));
        var maxTolerance = Math.max(minTolerance, toNumber(range && range.max, 0.25));
        var lowRange = minTolerance < 0.001;
        var wideRange = maxTolerance > 0.25;
        var stepBase = lowRange ? 0.004 : 0.009;
        var hardBase = lowRange ? 0.01 : 0.018;
        var stepCap = wideRange ? 0.16 : 0.085;
        var hardCap = wideRange ? 0.32 : 0.18;
        var nextDepth = getRawDepthValue(toIndex);
        var seedDelta = Math.abs(nextDepth - seedDepth);
        var boundary = getBoundaryCost(fromIndex, toIndex);
        var required = seedDelta;
        if (boundary.depth > hardBase) required = Math.max(required, (boundary.depth - hardBase) / 1.45);
        if (boundary.depth > stepBase) {
            required = Math.max(required, Math.min((boundary.depth - stepBase) / 0.82, seedDelta / 0.54));
        }
        if (imageMap && boundary.color > 0.26) {
            required = Math.max(required, Math.min((boundary.color - 0.26) / 1.9, (boundary.depth / 0.42 - stepBase) / 0.82));
        }
        if (imageMap && boundary.luma > 0.13) {
            required = Math.max(required, Math.min((boundary.luma - 0.13) / 1.35, (boundary.depth / 0.55 - stepBase) / 0.82));
        }
        if (boundary.depth > hardCap) required = maxTolerance + 1;
        if (boundary.depth > stepCap && seedDelta > maxTolerance * 0.54) required = maxTolerance + 1;
        return clamp(required, 0, maxTolerance + 1);
    }

    function computeSurfaceCostMap(seedPixel, range, maxTolerance, progress) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var sx = clamp(Math.round(toNumber(seedPixel && seedPixel.x, 0)), 0, width - 1);
        var sy = clamp(Math.round(toNumber(seedPixel && seedPixel.y, 0)), 0, height - 1);
        var seedIndex = sy * width + sx;
        var seedDepth = getRawDepthValue(seedIndex);
        var costs = new Float32Array(total);
        for (var index = 0; index < total; index += 1) costs[index] = Infinity;
        var heapIndexes = [];
        var heapCosts = [];
        costs[seedIndex] = 0;
        pushHeap(heapIndexes, heapCosts, seedIndex, 0);
        var visited = 0;
        var progressStep = Math.max(8192, Math.round(total / 16));
        while (heapIndexes.length) {
            var item = popHeap(heapIndexes, heapCosts);
            if (!item || item.cost > costs[item.pixel] + 0.000001) continue;
            if (item.cost > maxTolerance) continue;
            visited += 1;
            if (progress && visited % progressStep === 0) progress(Math.min(1, visited / Math.max(1, total)));
            var x = item.pixel % width;
            var y = Math.floor(item.pixel / width);
            var neighbors = [
                x > 0 ? item.pixel - 1 : -1,
                x < width - 1 ? item.pixel + 1 : -1,
                y > 0 ? item.pixel - width : -1,
                y < height - 1 ? item.pixel + width : -1
            ];
            for (var n = 0; n < neighbors.length; n += 1) {
                var next = neighbors[n];
                if (next < 0) continue;
                var required = getRequiredToleranceForMove(item.pixel, next, seedDepth, range);
                var nextCost = Math.max(item.cost, required);
                if (nextCost > maxTolerance || nextCost + 0.000001 >= costs[next]) continue;
                costs[next] = nextCost;
                pushHeap(heapIndexes, heapCosts, next, nextCost);
            }
        }
        return { costs: costs, seedIndex: seedIndex, visitedCount: visited };
    }

    function getRequiredLinearToleranceForMove(fromIndex, toIndex, seedDepth, range) {
        var minTolerance = Math.max(0.0005, toNumber(range && range.min, 0.002));
        var maxTolerance = Math.max(minTolerance, toNumber(range && range.max, 0.25));
        var nextDepth = getRawDepthValue(toIndex);
        var seedDelta = Math.abs(nextDepth - seedDepth);
        var boundary = getBoundaryCost(fromIndex, toIndex);
        var required = Math.max(seedDelta * 0.22, boundary.depth * 0.72);
        if (imageMap) {
            required = Math.max(required, Math.max(0, boundary.color - 0.24) * 0.48);
            required = Math.max(required, Math.max(0, boundary.luma - 0.12) * 0.68);
        }
        var hardDepth = maxTolerance > 0.25 ? 0.28 : 0.18;
        if (boundary.depth > hardDepth && seedDelta > maxTolerance * 0.38) return maxTolerance + 1;
        if (imageMap && boundary.color > 0.78 && boundary.depth > 0.08) return maxTolerance + 1;
        if (imageMap && boundary.luma > 0.52 && boundary.depth > 0.07) return maxTolerance + 1;
        return clamp(required, 0, maxTolerance + 1);
    }

    function getDirectionalDepthBarrier(fromIndex, toIndex) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var fx = fromIndex % width;
        var fy = Math.floor(fromIndex / width);
        var tx = toIndex % width;
        var ty = Math.floor(toIndex / width);
        var dx = clamp(tx - fx, -1, 1);
        var dy = clamp(ty - fy, -1, 1);
        var before = sampleDepthAt(fx - dx, fy - dy);
        var after = sampleDepthAt(tx + dx, ty + dy);
        var centerDelta = Math.abs(getRawDepthValue(fromIndex) - getRawDepthValue(toIndex));
        if (before === null || after === null) return centerDelta;
        return Math.max(centerDelta, Math.abs(after - before) * 0.72);
    }

    function mapLinearEdgeTolerance(tolerance, range) {
        var minTolerance = Math.max(0.0001, toNumber(range && range.min, 0.0001));
        var maxTolerance = Math.max(minTolerance, toNumber(range && range.max, 1));
        var normalized = clamp((toNumber(tolerance, minTolerance) - minTolerance) / Math.max(0.000001, maxTolerance - minTolerance), 0, 1);
        var curved = Math.pow(normalized, 0.62);
        return 0.0035 + curved * 0.072;
    }

    function getRequiredEdgeBoundedToleranceForMove(fromIndex, toIndex) {
        var boundary = getBoundaryCost(fromIndex, toIndex);
        var directionalDepth = getDirectionalDepthBarrier(fromIndex, toIndex);
        var required = Math.max(boundary.depth, directionalDepth);
        if (imageMap) {
            required = Math.max(required, boundary.luma * 0.34, boundary.color * 0.18);
        }
        return required;
    }

    function computeEdgeBoundedCostMap(seedPixel, maxCost, progress) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var sx = clamp(Math.round(toNumber(seedPixel && seedPixel.x, 0)), 0, width - 1);
        var sy = clamp(Math.round(toNumber(seedPixel && seedPixel.y, 0)), 0, height - 1);
        var seedIndex = sy * width + sx;
        var costs = new Float32Array(total);
        for (var index = 0; index < total; index += 1) costs[index] = Infinity;
        var heapIndexes = [];
        var heapCosts = [];
        costs[seedIndex] = 0;
        pushHeap(heapIndexes, heapCosts, seedIndex, 0);
        var visited = 0;
        var progressStep = Math.max(8192, Math.round(total / 16));
        while (heapIndexes.length) {
            var item = popHeap(heapIndexes, heapCosts);
            if (!item || item.cost > costs[item.pixel] + 0.000001) continue;
            if (item.cost > maxCost) continue;
            visited += 1;
            if (progress && visited % progressStep === 0) progress(Math.min(1, visited / Math.max(1, total)));
            var x = item.pixel % width;
            var y = Math.floor(item.pixel / width);
            var neighbors = [
                x > 0 ? item.pixel - 1 : -1,
                x < width - 1 ? item.pixel + 1 : -1,
                y > 0 ? item.pixel - width : -1,
                y < height - 1 ? item.pixel + width : -1,
                x > 0 && y > 0 ? item.pixel - width - 1 : -1,
                x < width - 1 && y > 0 ? item.pixel - width + 1 : -1,
                x > 0 && y < height - 1 ? item.pixel + width - 1 : -1,
                x < width - 1 && y < height - 1 ? item.pixel + width + 1 : -1
            ];
            for (var n = 0; n < neighbors.length; n += 1) {
                var next = neighbors[n];
                if (next < 0) continue;
                var required = getRequiredEdgeBoundedToleranceForMove(item.pixel, next);
                var nextCost = Math.max(item.cost, required);
                if (nextCost > maxCost || nextCost + 0.000001 >= costs[next]) continue;
                costs[next] = nextCost;
                pushHeap(heapIndexes, heapCosts, next, nextCost);
            }
        }
        return { costs: costs, seedIndex: seedIndex, visitedCount: visited };
    }

    function computeLinearStructureCostMap(seedPixel, range, maxTolerance, progress) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var sx = clamp(Math.round(toNumber(seedPixel && seedPixel.x, 0)), 0, width - 1);
        var sy = clamp(Math.round(toNumber(seedPixel && seedPixel.y, 0)), 0, height - 1);
        var seedIndex = sy * width + sx;
        var seedDepth = getRawDepthValue(seedIndex);
        var costs = new Float32Array(total);
        for (var index = 0; index < total; index += 1) costs[index] = Infinity;
        var heapIndexes = [];
        var heapCosts = [];
        costs[seedIndex] = 0;
        pushHeap(heapIndexes, heapCosts, seedIndex, 0);
        var visited = 0;
        var progressStep = Math.max(8192, Math.round(total / 16));
        while (heapIndexes.length) {
            var item = popHeap(heapIndexes, heapCosts);
            if (!item || item.cost > costs[item.pixel] + 0.000001) continue;
            if (item.cost > maxTolerance) continue;
            visited += 1;
            if (progress && visited % progressStep === 0) progress(Math.min(1, visited / Math.max(1, total)));
            var x = item.pixel % width;
            var y = Math.floor(item.pixel / width);
            var neighbors = [
                x > 0 ? item.pixel - 1 : -1,
                x < width - 1 ? item.pixel + 1 : -1,
                y > 0 ? item.pixel - width : -1,
                y < height - 1 ? item.pixel + width : -1
            ];
            for (var n = 0; n < neighbors.length; n += 1) {
                var next = neighbors[n];
                if (next < 0) continue;
                var required = getRequiredLinearToleranceForMove(item.pixel, next, seedDepth, range);
                var nextCost = Math.max(item.cost, required);
                if (nextCost > maxTolerance || nextCost + 0.000001 >= costs[next]) continue;
                costs[next] = nextCost;
                pushHeap(heapIndexes, heapCosts, next, nextCost);
            }
        }
        return { costs: costs, seedIndex: seedIndex, visitedCount: visited };
    }

    function sampleDepthAt(x, y) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        if (x < 0 || y < 0 || x >= width || y >= height) return null;
        return getRawDepthValue(y * width + x);
    }

    function getDepthIntegralCache() {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var key = width + 'x' + height + ':' + String(currentSourceKey || '');
        if (depthIntegralCache && depthIntegralCache.key === key && depthIntegralCache.integral instanceof Float64Array) {
            return depthIntegralCache;
        }
        var stride = width + 1;
        var integral = new Float64Array((width + 1) * (height + 1));
        for (var y = 0; y < height; y += 1) {
            var rowSum = 0;
            for (var x = 0; x < width; x += 1) {
                rowSum += getRawDepthValue(y * width + x);
                integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + rowSum;
            }
        }
        depthIntegralCache = {
            key: key,
            width: width,
            height: height,
            stride: stride,
            integral: integral
        };
        return depthIntegralCache;
    }

    function getDepthBoxAverage(index, radius) {
        var cache = getDepthIntegralCache();
        var width = cache.width;
        var height = cache.height;
        var stride = cache.stride;
        var x = index % width;
        var y = Math.floor(index / width);
        var r = Math.max(1, Math.round(toNumber(radius, 1)));
        var x1 = Math.max(0, x - r);
        var y1 = Math.max(0, y - r);
        var x2 = Math.min(width - 1, x + r);
        var y2 = Math.min(height - 1, y + r);
        var a = cache.integral[y1 * stride + x1];
        var b = cache.integral[y1 * stride + x2 + 1];
        var c = cache.integral[(y2 + 1) * stride + x1];
        var d = cache.integral[(y2 + 1) * stride + x2 + 1];
        var area = Math.max(1, (x2 - x1 + 1) * (y2 - y1 + 1));
        return (d - b - c + a) / area;
    }

    function getAverageDepthRing(index, radius) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var x = index % width;
        var y = Math.floor(index / width);
        var r = Math.max(1, Math.round(toNumber(radius, 1)));
        var samples = [
            [r, 0], [-r, 0], [0, r], [0, -r],
            [r, r], [-r, r], [r, -r], [-r, -r]
        ];
        var sum = 0;
        var count = 0;
        for (var sample = 0; sample < samples.length; sample += 1) {
            var value = sampleDepthAt(x + samples[sample][0], y + samples[sample][1]);
            if (value === null) continue;
            sum += value;
            count += 1;
        }
        return count ? sum / count : getRawDepthValue(index);
    }

    function getLinearFeaturePolarity(seedIndex) {
        var seedDepth = getRawDepthValue(seedIndex);
        var ring = (
            getDepthBoxAverage(seedIndex, 4) +
            getDepthBoxAverage(seedIndex, 8) +
            getDepthBoxAverage(seedIndex, 13)
        ) / 3;
        var delta = seedDepth - ring;
        if (Math.abs(delta) < 0.0025) return 0;
        return delta > 0 ? 1 : -1;
    }

    function getAxisCrossRelief(x, y, axis, polarity) {
        var center = sampleDepthAt(x, y);
        if (center === null) return 0;
        var sideSamples = [
            sampleDepthAt(x + axis.px * 2, y + axis.py * 2),
            sampleDepthAt(x - axis.px * 2, y - axis.py * 2),
            sampleDepthAt(x + axis.px * 4, y + axis.py * 4),
            sampleDepthAt(x - axis.px * 4, y - axis.py * 4),
            sampleDepthAt(x + axis.px * 6, y + axis.py * 6),
            sampleDepthAt(x - axis.px * 6, y - axis.py * 6)
        ];
        var side = averageDepthSamples(sideSamples);
        if (side === null) return 0;
        var relief = polarity > 0 ? center - side : side - center;
        return Math.max(0, relief);
    }

    function getLocalLinearFeatureProfile(seedIndex, polarity) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var index = clamp(Math.round(toNumber(seedIndex, 0)), 0, width * height - 1);
        var sx = index % width;
        var sy = Math.floor(index / width);
        var localPolarity = polarity || getLinearFeaturePolarity(index) || 0;
        if (!localPolarity) return null;
        var minRelief = 0.0022;
        var best = null;
        var secondScore = 0;
        for (var axisIndex = 0; axisIndex < LINEAR_AXES.length; axisIndex += 1) {
            var axis = LINEAR_AXES[axisIndex];
            var seedRelief = getAxisCrossRelief(sx, sy, axis, localPolarity);
            var runLength = seedRelief >= minRelief ? 1 : 0;
            var supportSum = seedRelief >= minRelief ? seedRelief : 0;
            var gapAllowance = 1;
            for (var direction = -1; direction <= 1; direction += 2) {
                var gaps = 0;
                var previousX = sx;
                var previousY = sy;
                for (var distance = 1; distance <= 16; distance += 1) {
                    var x = sx + axis.x * direction * distance;
                    var y = sy + axis.y * direction * distance;
                    if (x < 0 || y < 0 || x >= width || y >= height) break;
                    var relief = getAxisCrossRelief(x, y, axis, localPolarity);
                    var boundary = getBoundaryCost(previousY * width + previousX, y * width + x);
                    if (relief >= minRelief && boundary.depth <= 0.075) {
                        runLength += 1;
                        supportSum += relief;
                        gaps = 0;
                    } else {
                        gaps += 1;
                        if (gaps > gapAllowance) break;
                    }
                    previousX = x;
                    previousY = y;
                }
            }
            var support = runLength ? supportSum / runLength : 0;
            var runScore = clamp((runLength - 4) / 14, 0, 1);
            var supportScore = clamp((support - 0.0015) / 0.012, 0, 1);
            var score = runScore * 0.62 + supportScore * 0.38;
            if (!best || score > best.score) {
                if (best) secondScore = Math.max(secondScore, best.score);
                best = {
                    axisIndex: axisIndex,
                    runLength: runLength,
                    support: support,
                    score: score,
                    polarity: localPolarity
                };
            } else {
                secondScore = Math.max(secondScore, score);
            }
        }
        if (!best) return null;
        best.dominance = best.score / Math.max(0.001, secondScore);
        var clearlyLine = best.runLength >= 7 &&
            best.score >= 0.27 &&
            (best.dominance >= 1.08 || best.runLength >= 12 || best.support >= 0.0085);
        return clearlyLine ? best : null;
    }

    function buildLinearFeatureSupportMap(polarity) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var cacheKey = String(Math.round(toNumber(polarity, 0))) + ':' + width + 'x' + height;
        var support = depthFeatureSupportCache && depthFeatureSupportCache[cacheKey] instanceof Float32Array && depthFeatureSupportCache[cacheKey].length === total
            ? depthFeatureSupportCache[cacheKey]
            : null;
        if (!support) {
            support = new Float32Array(total);
            support.fill(-1);
            depthFeatureSupportCache[cacheKey] = support;
        }
        var radii = [3, 6, 10, 14];
        for (var index = 0; index < total; index += 1) {
            if (support[index] >= 0) continue;
            var center = getRawDepthValue(index);
            var best = 0;
            for (var r = 0; r < radii.length; r += 1) {
                var around = getAverageDepthRing(index, radii[r]);
                var relief = polarity > 0 ? center - around : polarity < 0 ? around - center : Math.abs(center - around);
                if (relief > best) best = relief;
            }
            support[index] = Math.max(0, best);
        }
        return support;
    }

    function getLazyLinearFeatureSupportMap(polarity) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var cacheKey = String(Math.round(toNumber(polarity, 0))) + ':' + width + 'x' + height;
        var support = depthFeatureSupportCache && depthFeatureSupportCache[cacheKey] instanceof Float32Array && depthFeatureSupportCache[cacheKey].length === total
            ? depthFeatureSupportCache[cacheKey]
            : null;
        if (!support) {
            support = new Float32Array(total);
            support.fill(-1);
            depthFeatureSupportCache[cacheKey] = support;
        }
        return { data: support, polarity: polarity };
    }

    function getFeatureSupportValue(supportMap, index) {
        if (supportMap instanceof Float32Array) {
            var direct = supportMap[index];
            return direct >= 0 ? direct : 0;
        }
        var data = supportMap && supportMap.data;
        if (!(data instanceof Float32Array) || index < 0 || index >= data.length) return 0;
        if (data[index] < 0) data[index] = getDepthFeatureRelief(index, supportMap.polarity);
        return data[index];
    }

    function getDepthFeatureRelief(index, polarity) {
        var center = getRawDepthValue(index);
        var best = 0;
        var radii = [3, 5, 8, 12, 16, 22];
        for (var r = 0; r < radii.length; r += 1) {
            var around = getDepthBoxAverage(index, radii[r]);
            var relief = polarity > 0 ? center - around : polarity < 0 ? around - center : Math.abs(center - around);
            if (relief > best) best = relief;
        }
        return Math.max(0, best);
    }

    function findDepthFeatureSeed(seedIndex) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var sx = seedIndex % width;
        var sy = Math.floor(seedIndex / width);
        var bestIndex = seedIndex;
        var bestPolarity = getLinearFeaturePolarity(seedIndex) || 0;
        var bestSupport = 0;
        var radius = 9;
        for (var y = sy - radius; y <= sy + radius; y += 1) {
            for (var x = sx - radius; x <= sx + radius; x += 1) {
                if (x < 0 || y < 0 || x >= width || y >= height) continue;
                var dx = x - sx;
                var dy = y - sy;
                var distance = Math.sqrt(dx * dx + dy * dy);
                if (distance > radius) continue;
                var index = y * width + x;
                var bright = getDepthFeatureRelief(index, 1);
                var dark = getDepthFeatureRelief(index, -1);
                var polarity = bright >= dark ? 1 : -1;
                var support = Math.max(bright, dark) - distance * 0.00075;
                if (support > bestSupport) {
                    bestSupport = support;
                    bestPolarity = polarity;
                    bestIndex = index;
                }
            }
        }
        if (!bestPolarity) bestPolarity = 1;
        return { index: bestIndex, polarity: bestPolarity, support: Math.max(0, bestSupport) };
    }

    function getDepthFeatureRequiredToleranceForSupport(support, seedSupport, range, softFactor) {
        var minTolerance = Math.max(0.0001, toNumber(range && range.min, 0.0001));
        var maxTolerance = Math.max(minTolerance, toNumber(range && range.max, 1));
        var seed = Math.max(0.0001, toNumber(seedSupport, 0));
        var factor = clamp(toNumber(softFactor, 0.58), 0.2, 1);
        var relative = toNumber(support, 0) / Math.max(0.0001, seed * factor);
        if (relative >= 0.98) return minTolerance;
        var powered = clamp((0.98 - relative) / 0.82, 0, 1);
        var normalized = Math.pow(powered, 1 / 0.56);
        return minTolerance + normalized * (maxTolerance - minTolerance);
    }

    function getDepthFeatureMoveCost(fromIndex, toIndex, featureSeed, supportMap, range) {
        var nextSupport = getFeatureSupportValue(supportMap, toIndex);
        if (nextSupport <= 0) return toNumber(range && range.max, 1) + 1;
        var supportRequired = getDepthFeatureRequiredToleranceForSupport(nextSupport, featureSeed && featureSeed.support, range, 0.58);
        var strictRequired = getDepthFeatureRequiredToleranceForSupport(nextSupport, featureSeed && featureSeed.support, range, 1);
        var boundary = getBoundaryCost(fromIndex, toIndex);
        var boundaryRequired = 0;
        if (boundary.depth > 0.014) boundaryRequired = Math.max(boundaryRequired, boundary.depth / 0.32);
        if (imageMap && boundary.luma > 0.2 && boundary.depth > 0.018) boundaryRequired = Math.max(boundaryRequired, 0.72);
        if (imageMap && boundary.color > 0.48 && boundary.depth > 0.024) boundaryRequired = Math.max(boundaryRequired, 0.82);
        if (strictRequired <= supportRequired * 0.72) boundaryRequired *= 0.35;
        return Math.max(supportRequired, boundaryRequired);
    }

    function computeDepthFeatureCostMap(featureSeed, range, supportMap, progress) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var seedIndex = Math.max(0, Math.min(total - 1, Math.round(toNumber(featureSeed && featureSeed.index, 0))));
        var maxTolerance = Math.max(toNumber(range && range.max, 1), 1);
        var costs = new Float32Array(total);
        for (var index = 0; index < total; index += 1) costs[index] = Infinity;
        var heapIndexes = [];
        var heapCosts = [];
        var visitedPixels = new Int32Array(total);
        costs[seedIndex] = 0;
        pushHeap(heapIndexes, heapCosts, seedIndex, 0);
        var visited = 0;
        var progressStep = Math.max(8192, Math.round(total / 16));
        var leakLimit = Math.max(512, Math.min(Math.round(total * 0.12), 45000));
        while (heapIndexes.length) {
            var item = popHeap(heapIndexes, heapCosts);
            if (!item || item.cost > costs[item.pixel] + 0.000001) continue;
            if (item.cost > maxTolerance) continue;
            visitedPixels[visited] = item.pixel;
            visited += 1;
            if (progress && visited % progressStep === 0) progress(Math.min(1, visited / Math.max(1, total)));
            if (visited > leakLimit) break;
            var x = item.pixel % width;
            var y = Math.floor(item.pixel / width);
            var neighbors = [
                x > 0 ? item.pixel - 1 : -1,
                x < width - 1 ? item.pixel + 1 : -1,
                y > 0 ? item.pixel - width : -1,
                y < height - 1 ? item.pixel + width : -1,
                x > 0 && y > 0 ? item.pixel - width - 1 : -1,
                x < width - 1 && y > 0 ? item.pixel - width + 1 : -1,
                x > 0 && y < height - 1 ? item.pixel + width - 1 : -1,
                x < width - 1 && y < height - 1 ? item.pixel + width + 1 : -1
            ];
            for (var n = 0; n < neighbors.length; n += 1) {
                var next = neighbors[n];
                if (next < 0) continue;
                var required = getDepthFeatureMoveCost(item.pixel, next, featureSeed, supportMap, range);
                var nextCost = Math.max(item.cost, required);
                if (nextCost > maxTolerance || nextCost + 0.000001 >= costs[next]) continue;
                costs[next] = nextCost;
                pushHeap(heapIndexes, heapCosts, next, nextCost);
            }
        }
        return { costs: costs, seedIndex: seedIndex, visitedCount: visited, visitedPixels: visitedPixels.slice(0, visited) };
    }

    function buildDepthFeatureLinearCandidates(seedPixel, tolerances, range, progress) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var sx = clamp(Math.round(toNumber(seedPixel && seedPixel.x, 0)), 0, width - 1);
        var sy = clamp(Math.round(toNumber(seedPixel && seedPixel.y, 0)), 0, height - 1);
        var seedIndex = sy * width + sx;
        var featureSeed = findDepthFeatureSeed(seedIndex);
        if (!featureSeed || featureSeed.support < 0.004) return [];
        var lineProfile = getLocalLinearFeatureProfile(featureSeed.index, featureSeed.polarity);
        if (!lineProfile) return [];
        if (progress) progress(0.08);
        var supportMap = getLazyLinearFeatureSupportMap(featureSeed.polarity);
        var costResult = computeDepthFeatureCostMap(featureSeed, range, supportMap, function (ratio) {
            if (progress) progress(0.08 + ratio * 0.62);
        });
        if (progress) progress(0.7);
        var list = (Array.isArray(tolerances) ? tolerances : []).slice().sort(function (a, b) { return a - b; });
        var minTolerance = Math.max(0.0005, toNumber(range && range.min, 0.0005));
        var maxTolerance = Math.max(minTolerance, toNumber(range && range.max, 0.5));
        var collected = [];
        for (var toleranceIndex = 0; toleranceIndex < list.length; toleranceIndex += 1) {
            var tolerance = clamp(toNumber(list[toleranceIndex], 0), minTolerance, maxTolerance);
            var normalized = clamp((tolerance - minTolerance) / Math.max(0.000001, maxTolerance - minTolerance), 0, 1);
            var threshold = Math.max(0.0022, featureSeed.support * (0.98 - Math.pow(normalized, 0.56) * 0.82));
            var softThreshold = Math.max(0.0018, threshold * 0.58);
            var mask = new Uint8Array(total);
            var visitedPixels = costResult.visitedPixels instanceof Int32Array ? costResult.visitedPixels : [];
            for (var visitedIndex = 0; visitedIndex < visitedPixels.length; visitedIndex += 1) {
                var pixel = visitedPixels[visitedIndex];
                if (costResult.costs[pixel] <= tolerance) mask[pixel] = 1;
            }
            if (!mask[seedIndex] && getFeatureSupportValue(supportMap, seedIndex) >= softThreshold) mask[seedIndex] = 1;
            if (!mask[featureSeed.index] && !mask[seedIndex]) continue;
            var connected = mask;
            var stats = getCandidateStats(connected, featureSeed.index, tolerance);
            stats.candidateKind = 'linear';
            stats.linearSideSupport = Math.max(featureSeed.support, stats.boundarySupport * 0.02);
            stats.linearTrimmedPixels = 0;
            stats.linearFeatureSupport = featureSeed.support;
            stats.linearFeaturePolarity = featureSeed.polarity;
            stats.linearSeedLinearity = lineProfile.score;
            stats.linearSeedRunLength = lineProfile.runLength;
            stats.linearSeedDominance = lineProfile.dominance;
            stats.linearSupport = getLinearSupport(stats);
            if (!isLinearStructureStats(stats)) continue;
            var repaired = repairDepthFeatureMaskGaps(connected, supportMap, mask[seedIndex] ? seedIndex : featureSeed.index, softThreshold, tolerance);
            connected = repaired && repaired.mask instanceof Uint8Array ? repaired.mask : connected;
            if (repaired && repaired.filledGapPixels) {
                stats = getCandidateStats(connected, featureSeed.index, tolerance);
                stats.candidateKind = 'linear';
                stats.linearSideSupport = Math.max(featureSeed.support, stats.boundarySupport * 0.02);
                stats.linearTrimmedPixels = 0;
                stats.linearFeatureSupport = featureSeed.support;
                stats.linearFeaturePolarity = featureSeed.polarity;
                stats.linearSeedLinearity = lineProfile.score;
                stats.linearSeedRunLength = lineProfile.runLength;
                stats.linearSeedDominance = lineProfile.dominance;
                stats.linearFilledGapPixels = Math.max(0, Math.round(toNumber(repaired.filledGapPixels, 0)));
                stats.linearSupport = getLinearSupport(stats);
                if (!isLinearStructureStats(stats)) continue;
            } else {
                stats.linearFilledGapPixels = 0;
            }
            collected.push({
                mask: connected,
                pixelCount: stats.pixelCount,
                depthLow: stats.depthLow,
                depthHigh: stats.depthHigh,
                tolerance: tolerance,
                stability: 0,
                boundarySupport: stats.boundarySupport,
                score: 0,
                backgroundRisk: stats.backgroundRisk,
                edgeTouchCount: stats.edgeTouchCount,
                candidateKind: 'linear',
                elongation: stats.elongation,
                estimatedWidthPx: stats.estimatedWidthPx,
                linearSupport: stats.linearSupport,
                linearSideSupport: stats.linearSideSupport,
                linearSeedLinearity: stats.linearSeedLinearity,
                linearSeedRunLength: stats.linearSeedRunLength,
                linearSeedDominance: stats.linearSeedDominance,
                linearTrimmedPixels: stats.linearTrimmedPixels,
                stats: stats
            });
            if (progress) progress(0.7 + 0.3 * ((toleranceIndex + 1) / Math.max(1, list.length)));
        }
        return collected;
    }

    var LINEAR_AXES = [
        { x: 1, y: 0, px: 0, py: 1 },
        { x: 0, y: 1, px: 1, py: 0 },
        { x: 1, y: 1, px: -1, py: 1 },
        { x: 1, y: -1, px: 1, py: 1 }
    ];

    function sampleDepthOffset(x, y, dx, dy, distance) {
        return sampleDepthAt(
            x + Math.round(toNumber(dx, 0) * toNumber(distance, 0)),
            y + Math.round(toNumber(dy, 0) * toNumber(distance, 0))
        );
    }

    function averageDepthSamples(samples) {
        var sum = 0;
        var count = 0;
        for (var index = 0; index < samples.length; index += 1) {
            var value = samples[index];
            if (value === null || !Number.isFinite(value)) continue;
            sum += value;
            count += 1;
        }
        return count ? sum / count : null;
    }

    function buildLinearFeatureMap(polarity) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var support = new Float32Array(total);
        var orientation = new Int8Array(total);
        var sideDistances = [2, 3, 5, 8, 12];
        for (var index = 0; index < total; index += 1) {
            orientation[index] = -1;
            var x = index % width;
            var y = Math.floor(index / width);
            var best = 0;
            var bestAxis = -1;
            for (var axisIndex = 0; axisIndex < LINEAR_AXES.length; axisIndex += 1) {
                var axis = LINEAR_AXES[axisIndex];
                var centerLine = averageDepthSamples([
                    getRawDepthValue(index),
                    sampleDepthOffset(x, y, axis.x, axis.y, 1),
                    sampleDepthOffset(x, y, -axis.x, -axis.y, 1),
                    sampleDepthOffset(x, y, axis.x, axis.y, 2),
                    sampleDepthOffset(x, y, -axis.x, -axis.y, 2)
                ]);
                if (centerLine === null) continue;
                for (var sideIndex = 0; sideIndex < sideDistances.length; sideIndex += 1) {
                    var side = sideDistances[sideIndex];
                    var sideMean = averageDepthSamples([
                        sampleDepthOffset(x, y, axis.px, axis.py, side),
                        sampleDepthOffset(x, y, -axis.px, -axis.py, side),
                        sampleDepthAt(x + axis.x + axis.px * side, y + axis.y + axis.py * side),
                        sampleDepthAt(x - axis.x + axis.px * side, y - axis.y + axis.py * side),
                        sampleDepthAt(x + axis.x - axis.px * side, y + axis.y - axis.py * side),
                        sampleDepthAt(x - axis.x - axis.px * side, y - axis.y - axis.py * side)
                    ]);
                    if (sideMean === null) continue;
                    var alongA = sampleDepthOffset(x, y, axis.x, axis.y, 3);
                    var alongB = sampleDepthOffset(x, y, -axis.x, -axis.y, 3);
                    var alongPenalty = 0;
                    var alongCount = 0;
                    if (alongA !== null) {
                        alongPenalty += Math.abs(alongA - centerLine);
                        alongCount += 1;
                    }
                    if (alongB !== null) {
                        alongPenalty += Math.abs(alongB - centerLine);
                        alongCount += 1;
                    }
                    alongPenalty = alongCount ? alongPenalty / alongCount : 0;
                    var relief = polarity > 0
                        ? centerLine - sideMean
                        : polarity < 0
                            ? sideMean - centerLine
                            : Math.abs(centerLine - sideMean);
                    var score = relief - alongPenalty * 0.28;
                    if (score > best) {
                        best = score;
                        bestAxis = axisIndex;
                    }
                }
            }
            support[index] = Math.max(0, best);
            orientation[index] = bestAxis;
        }
        return { support: support, orientation: orientation };
    }

    function getLinearMoveAlignment(orientationIndex, dx, dy) {
        var axis = LINEAR_AXES[Math.max(0, Math.min(LINEAR_AXES.length - 1, Math.round(toNumber(orientationIndex, 0))))];
        if (!axis) return 0;
        var moveLength = Math.sqrt(dx * dx + dy * dy) || 1;
        var axisLength = Math.sqrt(axis.x * axis.x + axis.y * axis.y) || 1;
        return Math.abs((dx * axis.x + dy * axis.y) / (moveLength * axisLength));
    }

    function findLinearFeatureSeed(seedIndex, featureMap) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var support = featureMap && featureMap.support;
        if (!(support instanceof Float32Array)) return seedIndex;
        var sx = seedIndex % width;
        var sy = Math.floor(seedIndex / width);
        var best = seedIndex;
        var bestScore = support[seedIndex] || 0;
        var radius = 9;
        for (var dy = -radius; dy <= radius; dy += 1) {
            for (var dx = -radius; dx <= radius; dx += 1) {
                var x = sx + dx;
                var y = sy + dy;
                if (x < 0 || y < 0 || x >= width || y >= height) continue;
                var index = y * width + x;
                var distance = Math.sqrt(dx * dx + dy * dy);
                if (distance > radius) continue;
                var score = (support[index] || 0) - distance * 0.0007;
                if (score > bestScore) {
                    bestScore = score;
                    best = index;
                }
            }
        }
        return best;
    }

    function buildOrientedLinearCandidateMask(seedIndex, tolerance, range, featureMap) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var support = featureMap && featureMap.support;
        var orientation = featureMap && featureMap.orientation;
        if (!(support instanceof Float32Array) || !(orientation instanceof Int8Array)) return null;
        var minTolerance = Math.max(0.0005, toNumber(range && range.min, 0.0005));
        var maxTolerance = Math.max(minTolerance, toNumber(range && range.max, 0.5));
        var norm = Math.sqrt(clamp((toNumber(tolerance, minTolerance) - minTolerance) / Math.max(0.000001, maxTolerance - minTolerance), 0, 1));
        var coreSeed = findLinearFeatureSeed(seedIndex, featureMap);
        var seedSupport = Math.max(support[coreSeed] || 0, support[seedIndex] || 0);
        if (seedSupport < 0.0035) return null;
        var threshold = Math.max(0.0022, seedSupport * (0.95 - norm * 0.78));
        var sideThreshold = Math.max(0.0016, threshold * 0.58);
        var maxSideSteps = Math.max(1, Math.min(6, Math.round(1 + norm * 5)));
        var mask = new Uint8Array(total);
        var sideDistance = new Int8Array(total);
        for (var clear = 0; clear < total; clear += 1) sideDistance[clear] = -1;
        var queue = new Int32Array(total);
        var head = 0;
        var tail = 0;
        mask[coreSeed] = 1;
        sideDistance[coreSeed] = 0;
        queue[tail] = coreSeed;
        tail += 1;
        var leakLimit = Math.max(64, Math.round(total * 0.16));
        while (head < tail) {
            var current = queue[head];
            head += 1;
            var cx = current % width;
            var cy = Math.floor(current / width);
            var neighbors = [
                cx > 0 ? current - 1 : -1,
                cx < width - 1 ? current + 1 : -1,
                cy > 0 ? current - width : -1,
                cy < height - 1 ? current + width : -1,
                cx > 0 && cy > 0 ? current - width - 1 : -1,
                cx < width - 1 && cy > 0 ? current - width + 1 : -1,
                cx > 0 && cy < height - 1 ? current + width - 1 : -1,
                cx < width - 1 && cy < height - 1 ? current + width + 1 : -1
            ];
            for (var n = 0; n < neighbors.length; n += 1) {
                var next = neighbors[n];
                if (next < 0 || mask[next]) continue;
                var nx = next % width;
                var ny = Math.floor(next / width);
                var moveX = nx - cx;
                var moveY = ny - cy;
                var alignHere = orientation[current] >= 0 ? getLinearMoveAlignment(orientation[current], moveX, moveY) : 0;
                var alignNext = orientation[next] >= 0 ? getLinearMoveAlignment(orientation[next], moveX, moveY) : 0;
                var alignment = Math.max(alignHere, alignNext);
                var nextSupport = support[next] || 0;
                var movingAlong = alignment >= 0.48;
                var nextSideDistance = movingAlong ? sideDistance[current] : sideDistance[current] + 1;
                if (nextSideDistance > maxSideSteps) continue;
                var requiredSupport = movingAlong ? threshold : Math.max(threshold * 1.18, sideThreshold);
                if (nextSupport < requiredSupport) continue;
                var boundary = getBoundaryCost(current, next);
                if (!movingAlong && boundary.depth > Math.max(0.018, tolerance * 0.52) && nextSupport < threshold * 1.45) continue;
                if (imageMap && !movingAlong && boundary.luma > 0.24 && boundary.depth > 0.025 && nextSupport < threshold * 1.55) continue;
                mask[next] = 1;
                sideDistance[next] = nextSideDistance;
                queue[tail] = next;
                tail += 1;
                if (tail > leakLimit) return null;
            }
        }
        if (!mask[seedIndex] && support[seedIndex] >= sideThreshold) mask[seedIndex] = 1;
        var connected = keepSeedConnectedPixels(mask, mask[seedIndex] ? seedIndex : coreSeed);
        if (!connected) return null;
        return {
            mask: connected,
            sideSupport: seedSupport,
            trimmedPixels: 0,
            coreSeed: coreSeed,
            threshold: threshold
        };
    }

    function keepSeedConnectedPixels(mask, seedIndex) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        if (!(mask instanceof Uint8Array) || mask.length !== total || !mask[seedIndex]) return null;
        var result = new Uint8Array(total);
        var queue = new Int32Array(total);
        var head = 0;
        var tail = 0;
        result[seedIndex] = 1;
        queue[tail] = seedIndex;
        tail += 1;
        while (head < tail) {
            var index = queue[head];
            head += 1;
            var x = index % width;
            var y = Math.floor(index / width);
            var neighbors = [
                x > 0 ? index - 1 : -1,
                x < width - 1 ? index + 1 : -1,
                y > 0 ? index - width : -1,
                y < height - 1 ? index + width : -1
            ];
            for (var n = 0; n < neighbors.length; n += 1) {
                var next = neighbors[n];
                if (next < 0 || result[next] || !mask[next]) continue;
                result[next] = 1;
                queue[tail] = next;
                tail += 1;
            }
        }
        return result;
    }

    function repairDepthFeatureMaskGaps(mask, supportMap, seedIndex, threshold, tolerance) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var hasSupportMap = supportMap instanceof Float32Array || supportMap && supportMap.data instanceof Float32Array;
        if (!(mask instanceof Uint8Array) || mask.length !== total || !hasSupportMap) {
            return { mask: mask, filledGapPixels: 0 };
        }
        var minX = width;
        var minY = height;
        var maxX = -1;
        var maxY = -1;
        for (var bboxIndex = 0; bboxIndex < total; bboxIndex += 1) {
            if (!mask[bboxIndex]) continue;
            var bx = bboxIndex % width;
            var by = Math.floor(bboxIndex / width);
            minX = Math.min(minX, bx);
            maxX = Math.max(maxX, bx);
            minY = Math.min(minY, by);
            maxY = Math.max(maxY, by);
        }
        if (maxX < minX || maxY < minY) return { mask: mask, filledGapPixels: 0 };
        minX = Math.max(0, minX - 2);
        minY = Math.max(0, minY - 2);
        maxX = Math.min(width - 1, maxX + 2);
        maxY = Math.min(height - 1, maxY + 2);
        var current = new Uint8Array(mask);
        var filledGapPixels = 0;
        var supportFloor = Math.max(0.0009, toNumber(threshold, 0.002) * 0.24);
        var maxGap = Math.max(4, Math.min(18, Math.round(5 + Math.sqrt(Math.max(1, (maxX - minX + 1) * (maxY - minY + 1))) * 0.035 + toNumber(tolerance, 0.026) * 8)));
        function canFillInteriorGap(startIndex, endIndex, step) {
            var startDepth = getRawDepthValue(startIndex);
            var endDepth = getRawDepthValue(endIndex);
            var targetDepth = (startDepth + endDepth) / 2;
            var depthLimit = Math.max(0.026, toNumber(tolerance, 0.026) * 0.42);
            var supportLimit = supportFloor * 0.7;
            for (var pixel = startIndex + step; pixel !== endIndex; pixel += step) {
                if (Math.abs(getRawDepthValue(pixel) - targetDepth) > depthLimit && getFeatureSupportValue(supportMap, pixel) < supportLimit) {
                    return false;
                }
                var previous = pixel - step;
                var boundary = getBoundaryCost(previous, pixel);
                if (boundary.depth > Math.max(0.045, toNumber(tolerance, 0.026) * 0.65) && getFeatureSupportValue(supportMap, pixel) < supportFloor) {
                    return false;
                }
            }
            return true;
        }
        function fillScanlineGaps(horizontal) {
            var changed = 0;
            var outerStart = horizontal ? minY : minX;
            var outerEnd = horizontal ? maxY : maxX;
            var innerStart = horizontal ? minX : minY;
            var innerEnd = horizontal ? maxX : maxY;
            var step = horizontal ? 1 : width;
            for (var outer = outerStart; outer <= outerEnd; outer += 1) {
                var last = -1;
                for (var inner = innerStart; inner <= innerEnd; inner += 1) {
                    var index = horizontal ? outer * width + inner : inner * width + outer;
                    if (!current[index]) continue;
                    if (last >= 0) {
                        var gap = horizontal ? (index - last) - 1 : ((index - last) / width) - 1;
                        if (gap > 0 && gap <= maxGap && canFillInteriorGap(last, index, step)) {
                            for (var fill = last + step; fill !== index; fill += step) {
                                if (!current[fill]) {
                                    current[fill] = 1;
                                    changed += 1;
                                }
                            }
                        }
                    }
                    last = index;
                }
            }
            return changed;
        }
        var scanlineFilled = fillScanlineGaps(true) + fillScanlineGaps(false);
        filledGapPixels += scanlineFilled;
        for (var pass = 0; pass < 3; pass += 1) {
            var nextMask = new Uint8Array(current);
            var changed = 0;
            for (var y = minY; y <= maxY; y += 1) {
                for (var x = minX; x <= maxX; x += 1) {
                var index = y * width + x;
                if (current[index]) continue;
                if (getFeatureSupportValue(supportMap, index) < supportFloor) continue;
                var orthogonal = 0;
                var diagonal = 0;
                var neighbors = [
                    x > 0 ? index - 1 : -1,
                    x < width - 1 ? index + 1 : -1,
                    y > 0 ? index - width : -1,
                    y < height - 1 ? index + width : -1,
                    x > 0 && y > 0 ? index - width - 1 : -1,
                    x < width - 1 && y > 0 ? index - width + 1 : -1,
                    x > 0 && y < height - 1 ? index + width - 1 : -1,
                    x < width - 1 && y < height - 1 ? index + width + 1 : -1
                ];
                for (var n = 0; n < neighbors.length; n += 1) {
                    var neighbor = neighbors[n];
                    if (neighbor < 0 || !current[neighbor]) continue;
                    if (n < 4) orthogonal += 1;
                    else diagonal += 1;
                }
                if (orthogonal >= 3 || (orthogonal >= 2 && diagonal >= 2) || (pass > 0 && orthogonal >= 2 && getFeatureSupportValue(supportMap, index) >= supportFloor * 1.7)) {
                    nextMask[index] = 1;
                    changed += 1;
                }
                }
            }
            if (!changed) break;
            current = nextMask;
            filledGapPixels += changed;
        }
        return {
            mask: current,
            filledGapPixels: filledGapPixels
        };
    }

    function trimLinearCandidateMask(mask, costs, seedIndex, tolerance, supportMap, polarity) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        if (!(mask instanceof Uint8Array) || mask.length !== total || !(supportMap instanceof Float32Array)) {
            return { mask: mask, sideSupport: 0, trimmedPixels: 0 };
        }
        var minDim = Math.min(width, height);
        var threshold = clamp(0.006 + toNumber(tolerance, 0.026) * 0.05, 0.006, 0.03);
        var softThreshold = Math.max(0.0025, threshold * 0.42);
        var seedAllowance = Math.max(0.0015, toNumber(tolerance, 0.026) * 0.09);
        var core = new Uint8Array(total);
        var kept = 0;
        var supportSum = 0;
        var original = 0;
        var bestCore = -1;
        var bestCoreScore = -Infinity;
        var seedX = seedIndex % width;
        var seedY = Math.floor(seedIndex / width);
        for (var index = 0; index < total; index += 1) {
            if (!mask[index]) continue;
            original += 1;
            var support = supportMap[index];
            var isCore = support >= threshold || (support >= softThreshold && costs instanceof Float32Array && costs[index] <= seedAllowance);
            if (!isCore) continue;
            core[index] = 1;
            var x = index % width;
            var y = Math.floor(index / width);
            var distance = Math.abs(x - seedX) + Math.abs(y - seedY);
            var score = support - distance * 0.0008;
            if (score > bestCoreScore) {
                bestCoreScore = score;
                bestCore = index;
            }
        }
        var coreSeed = core[seedIndex] ? seedIndex : bestCore;
        if (coreSeed < 0) return null;
        var connectedCore = keepSeedConnectedPixels(core, coreSeed);
        if (!connectedCore) return null;
        var maxRadius = Math.max(3, Math.min(Math.round(minDim * 0.04), Math.round(3 + toNumber(tolerance, 0.026) * 24)));
        var trimmed = new Uint8Array(total);
        var distances = new Int16Array(total);
        for (var clear = 0; clear < total; clear += 1) distances[clear] = -1;
        var queue = new Int32Array(total);
        var head = 0;
        var tail = 0;
        for (var seed = 0; seed < total; seed += 1) {
            if (!connectedCore[seed]) continue;
            trimmed[seed] = 1;
            distances[seed] = 0;
            queue[tail] = seed;
            tail += 1;
            supportSum += supportMap[seed];
            kept += 1;
        }
        while (head < tail) {
            var current = queue[head];
            head += 1;
            var currentDistance = distances[current];
            if (currentDistance >= maxRadius) continue;
            var cx = current % width;
            var cy = Math.floor(current / width);
            var neighbors = [
                cx > 0 ? current - 1 : -1,
                cx < width - 1 ? current + 1 : -1,
                cy > 0 ? current - width : -1,
                cy < height - 1 ? current + width : -1
            ];
            for (var n = 0; n < neighbors.length; n += 1) {
                var next = neighbors[n];
                if (next < 0 || distances[next] >= 0 || !mask[next]) continue;
                var nextSupport = supportMap[next];
                var nearSeed = costs instanceof Float32Array && costs[next] <= seedAllowance;
                if (nextSupport < softThreshold && !nearSeed) continue;
                var boundary = getBoundaryCost(current, next);
                if (boundary.depth > Math.max(0.018, toNumber(tolerance, 0.026) * 0.55) && nextSupport < threshold) continue;
                if (imageMap && boundary.luma > 0.28 && boundary.depth > 0.035 && nextSupport < threshold) continue;
                distances[next] = currentDistance + 1;
                trimmed[next] = 1;
                queue[tail] = next;
                tail += 1;
                supportSum += nextSupport;
                kept += 1;
            }
        }
        var connected = keepSeedConnectedPixels(trimmed, trimmed[seedIndex] ? seedIndex : coreSeed);
        if (!connected) return null;
        var repaired = repairMaskHoles(connected, tolerance);
        var finalMask = repaired && repaired.mask instanceof Uint8Array ? repaired.mask : connected;
        var finalCount = countMaskPixels(finalMask);
        if (finalCount < 5) return null;
        return {
            mask: finalMask,
            sideSupport: kept ? supportSum / kept : 0,
            trimmedPixels: Math.max(0, original - finalCount)
        };
    }

    function buildLinearStructureCandidates(seedPixel, tolerances, range, baseTolerance, progress) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var list = (Array.isArray(tolerances) ? tolerances : []).slice().sort(function (a, b) { return a - b; });
        var featureCandidates = buildDepthFeatureLinearCandidates(seedPixel, list, range, function (ratio) {
            if (progress) progress(Math.min(0.95, ratio));
        });
        if (featureCandidates.length) {
            return {
                candidates: featureCandidates,
                diagnostics: {
                    method: 'depth-feature-linear-component',
                    visitedCount: 0,
                    candidateCount: featureCandidates.length,
                    baseTolerance: baseTolerance
                }
            };
        }
        var sx = clamp(Math.round(toNumber(seedPixel && seedPixel.x, 0)), 0, width - 1);
        var sy = clamp(Math.round(toNumber(seedPixel && seedPixel.y, 0)), 0, height - 1);
        var seedIndex = sy * width + sx;
        var featureSeed = findDepthFeatureSeed(seedIndex);
        var linearProfile = featureSeed && featureSeed.support >= 0.0035
            ? getLocalLinearFeatureProfile(featureSeed.index, featureSeed.polarity)
            : getLocalLinearFeatureProfile(seedIndex, getLinearFeaturePolarity(seedIndex));
        if (!linearProfile) {
            return {
                candidates: [],
                diagnostics: {
                    method: 'linear-structure-skipped',
                    visitedCount: 0,
                    candidateCount: 0,
                    baseTolerance: baseTolerance
                }
            };
        }
        var maxMappedTolerance = 0;
        for (var mapIndex = 0; mapIndex < list.length; mapIndex += 1) {
            maxMappedTolerance = Math.max(maxMappedTolerance, mapLinearEdgeTolerance(list[mapIndex], range));
        }
        if (progress) progress(0.05);
        var costResult = computeEdgeBoundedCostMap(seedPixel, Math.max(0.08, maxMappedTolerance), function (ratio) {
            if (progress) progress(0.05 + ratio * 0.72);
        });
        var collected = [];
        for (var toleranceIndex = 0; toleranceIndex < list.length; toleranceIndex += 1) {
            var tolerance = clamp(toNumber(list[toleranceIndex], 0), toNumber(range && range.min, 0.0005), toNumber(range && range.max, 0.5));
            var edgeTolerance = mapLinearEdgeTolerance(tolerance, range);
            var mask = new Uint8Array(total);
            for (var pixel = 0; pixel < total; pixel += 1) {
                if (costResult.costs[pixel] <= edgeTolerance) mask[pixel] = 1;
            }
            var connected = keepSeedConnectedPixels(mask, costResult.seedIndex);
            if (!connected) continue;
            var stats = getCandidateStats(connected, costResult.seedIndex, tolerance);
            stats.candidateKind = 'linear';
            stats.linearSideSupport = stats.boundarySupport * 0.028;
            stats.linearTrimmedPixels = 0;
            stats.linearEdgeTolerance = edgeTolerance;
            stats.linearSeedLinearity = linearProfile.score;
            stats.linearSeedRunLength = linearProfile.runLength;
            stats.linearSeedDominance = linearProfile.dominance;
            stats.linearSupport = getLinearSupport(stats);
            if (!isLinearStructureStats(stats)) continue;
            collected.push({
                mask: connected,
                pixelCount: stats.pixelCount,
                depthLow: stats.depthLow,
                depthHigh: stats.depthHigh,
                tolerance: tolerance,
                stability: 0,
                boundarySupport: stats.boundarySupport,
                score: 0,
                backgroundRisk: stats.backgroundRisk,
                edgeTouchCount: stats.edgeTouchCount,
                candidateKind: 'linear',
                elongation: stats.elongation,
                estimatedWidthPx: stats.estimatedWidthPx,
                linearSupport: stats.linearSupport,
                linearSideSupport: stats.linearSideSupport,
                linearSeedLinearity: stats.linearSeedLinearity,
                linearSeedRunLength: stats.linearSeedRunLength,
                linearSeedDominance: stats.linearSeedDominance,
                linearTrimmedPixels: stats.linearTrimmedPixels,
                stats: stats
            });
            if (progress) progress(0.78 + 0.22 * ((toleranceIndex + 1) / Math.max(1, list.length)));
        }
        return {
            candidates: collected,
            diagnostics: {
                method: 'edge-bounded-linear-structure',
                visitedCount: costResult.visitedCount,
                candidateCount: collected.length,
                baseTolerance: baseTolerance
            }
        };
    }

    function buildCostSurfaceCandidates(seedPixel, tolerances, range, baseTolerance, progress) {
        var width = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.width, 1)));
        var height = Math.max(1, Math.round(toNumber(rawDepthMap && rawDepthMap.height, 1)));
        var total = width * height;
        var list = (Array.isArray(tolerances) ? tolerances : []).slice().sort(function (a, b) { return a - b; });
        var maxTolerance = Math.max(toNumber(range && range.max, 0.5), list.length ? list[list.length - 1] : 0.5);
        if (progress) progress({ completed: 0, total: list.length + 2, stage: 'Building depth-feature candidates...' });
        var earlyLinear = buildDepthFeatureLinearCandidates(seedPixel, list, range, function (ratio) {
            if (progress) progress({ completed: Math.min(0.95, ratio), total: list.length + 2, stage: 'Building depth-feature candidates...' });
        });
        if (earlyLinear.length) {
            var earlyResult = finalizeCandidates(earlyLinear, baseTolerance, range);
            earlyResult.diagnostics = {
                method: 'depth-feature-linear-component-fast',
                visitedCount: 0,
                toleranceCount: list.length,
                linearCandidateCount: Array.isArray(earlyResult.candidates) ? earlyResult.candidates.length : 0,
                linearVisitedCount: 0,
                earlyLinear: true
            };
            return earlyResult;
        }
        if (progress) progress({ completed: 0, total: list.length + 1, stage: 'Building surface cache...' });
        var costResult = computeSurfaceCostMap(seedPixel, range, maxTolerance, function (ratio) {
            if (progress) progress({ completed: Math.min(0.95, ratio), total: list.length + 1, stage: 'Building surface cache...' });
        });
        if (progress) progress({ completed: 1, total: list.length + 1, stage: 'Building candidates...' });
        var collected = [];
        for (var toleranceIndex = 0; toleranceIndex < list.length; toleranceIndex += 1) {
            var tolerance = clamp(toNumber(list[toleranceIndex], 0), toNumber(range && range.min, 0.0005), maxTolerance);
            var mask = new Uint8Array(total);
            for (var pixel = 0; pixel < total; pixel += 1) {
                if (costResult.costs[pixel] <= tolerance) mask[pixel] = 1;
            }
            var repaired = repairMaskHoles(mask, tolerance);
            var finalMask = repaired && repaired.mask instanceof Uint8Array ? repaired.mask : mask;
            var stats = getCandidateStats(finalMask, costResult.seedIndex, tolerance);
            stats.filledHolePixels = Math.max(0, Math.round(toNumber(repaired && repaired.filledHolePixels, 0)));
            var pruned = pruneSurfaceMaskLeaks(finalMask, costResult.seedIndex, tolerance, stats);
            if (pruned && pruned.mask instanceof Uint8Array && pruned.mask !== finalMask && pruned.prunedPixels > 0) {
                finalMask = pruned.mask;
                stats = getCandidateStats(finalMask, costResult.seedIndex, tolerance);
                stats.filledHolePixels = Math.max(0, Math.round(toNumber(repaired && repaired.filledHolePixels, 0)));
                stats.prunedLeakPixels = Math.max(0, Math.round(toNumber(pruned.prunedPixels, 0)));
            }
            if (stats.pixelCount) {
                collected.push({
                    mask: finalMask,
                    pixelCount: stats.pixelCount,
                    depthLow: stats.depthLow,
                    depthHigh: stats.depthHigh,
                    tolerance: tolerance,
                    stability: 0,
                    boundarySupport: stats.boundarySupport,
                    score: 0,
                    candidateKind: 'surface',
                    backgroundRisk: stats.backgroundRisk,
                    edgeTouchCount: stats.edgeTouchCount,
                    stats: stats
                });
            }
            if (progress) progress({ completed: toleranceIndex + 2, total: list.length + 1, stage: 'Building candidates...' });
        }
        if (progress) progress({ completed: list.length + 1, total: list.length + 2, stage: 'Building linear candidates...' });
        var linearResult = buildLinearStructureCandidates(seedPixel, list, range, baseTolerance, function (ratio) {
            if (progress) progress({ completed: list.length + 1 + Math.min(0.95, ratio), total: list.length + 2, stage: 'Building linear candidates...' });
        });
        Array.prototype.push.apply(collected, linearResult.candidates || []);
        var result = finalizeCandidates(collected, baseTolerance, range);
        var linearCount = 0;
        (Array.isArray(result.candidates) ? result.candidates : []).forEach(function (candidate) {
            if (candidate && candidate.candidateKind === 'linear') linearCount += 1;
        });
        result.diagnostics = {
            method: 'single-pass-cost',
            visitedCount: costResult.visitedCount,
            toleranceCount: list.length,
            linearCandidateCount: linearCount,
            linearVisitedCount: linearResult && linearResult.diagnostics && linearResult.diagnostics.visitedCount || 0
        };
        return result;
    }

    function setSource(message) {
        currentSourceKey = String(message.sourceKey || '');
        depthFeatureSupportCache = Object.create(null);
        depthIntegralCache = null;
        var raw = message.rawDepthMap || {};
        var rawWidth = Math.max(1, Math.round(toNumber(raw.width, 1)));
        var rawHeight = Math.max(1, Math.round(toNumber(raw.height, 1)));
        rawDepthMap = {
            width: rawWidth,
            height: rawHeight,
            data: raw.data instanceof Uint8ClampedArray ? raw.data : new Uint8ClampedArray(raw.data || [])
        };
        var image = message.imageData || null;
        if (image && image.data) {
            imageMap = {
                width: Math.max(1, Math.round(toNumber(image.width, rawWidth))),
                height: Math.max(1, Math.round(toNumber(image.height, rawHeight))),
                data: image.data instanceof Uint8ClampedArray ? image.data : new Uint8ClampedArray(image.data || [])
            };
        } else {
            imageMap = null;
        }
    }

    self.onmessage = function (event) {
        var message = event && event.data || {};
        var requestId = String(message.requestId || '');
        try {
            if (message.type === 'heightmap-surface-init') {
                setSource(message);
                self.postMessage({ type: 'heightmap-surface-ready', requestId: requestId, sourceKey: currentSourceKey });
                return;
            }
            if (message.type !== 'heightmap-surface-build' && message.type !== 'heightmap-surface-build-cost') return;
            if (String(message.sourceKey || '') !== currentSourceKey || !rawDepthMap || !rawDepthMap.data) {
                throw new Error('HEIGHTMAP_SURFACE_SOURCE_MISMATCH');
            }
            var tolerances = Array.isArray(message.tolerances) ? message.tolerances : [];
            var seedPixel = message.seedPixel || null;
            var range = message.range || {};
            if (message.type === 'heightmap-surface-build-cost') {
                var result = buildCostSurfaceCandidates(seedPixel, tolerances, range, toNumber(message.baseTolerance, toNumber(range.defaultValue, 0.026)), function (progress) {
                    self.postMessage({
                        type: 'heightmap-surface-progress',
                        requestId: requestId,
                        completed: progress.completed,
                        total: progress.total,
                        stage: progress.stage
                    });
                });
                var resultTransfer = [];
                (Array.isArray(result.candidates) ? result.candidates : []).forEach(function (candidate) {
                    if (candidate && candidate.mask instanceof Uint8Array) resultTransfer.push(candidate.mask.buffer);
                });
                self.postMessage({
                    type: 'heightmap-surface-result',
                    requestId: requestId,
                    sourceKey: currentSourceKey,
                    candidates: result.candidates || [],
                    selectedIndex: Math.max(-1, Math.round(toNumber(result.selectedIndex, -1))),
                    diagnostics: result.diagnostics || {}
                }, resultTransfer);
                return;
            }
            var candidates = [];
            var transfer = [];
            for (var index = 0; index < tolerances.length; index += 1) {
                var candidate = collectComponent(seedPixel, tolerances[index], range);
                if (candidate && candidate.mask instanceof Uint8Array) {
                    transfer.push(candidate.mask.buffer);
                    candidates.push(candidate);
                }
                self.postMessage({
                    type: 'heightmap-surface-progress',
                    requestId: requestId,
                    completed: index + 1,
                    total: tolerances.length
                });
            }
            self.postMessage({
                type: 'heightmap-surface-result',
                requestId: requestId,
                sourceKey: currentSourceKey,
                candidates: candidates
            }, transfer);
        } catch (error) {
            self.postMessage({
                type: 'heightmap-surface-error',
                requestId: requestId,
                error: String(error && error.message || error || 'HEIGHTMAP_SURFACE_WORKER_FAILED')
            });
        }
    };
})();
