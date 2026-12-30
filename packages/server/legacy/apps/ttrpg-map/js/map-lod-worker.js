'use strict';

function clampNumber(value, minimum, maximum) {
    var number = Number(value);
    if (!Number.isFinite(number)) number = minimum;
    return Math.max(minimum, Math.min(maximum, number));
}

function getSafeSize(width, height, maxDimension, maxPixels) {
    var sourceWidth = Math.max(1, Math.round(Number(width) || 1));
    var sourceHeight = Math.max(1, Math.round(Number(height) || 1));
    var scale = Math.min(
        1,
        Math.max(1, Number(maxDimension) || 8192) / sourceWidth,
        Math.max(1, Number(maxDimension) || 8192) / sourceHeight,
        Math.sqrt(Math.max(1, Number(maxPixels) || 36000000) / Math.max(1, sourceWidth * sourceHeight))
    );
    return {
        width: Math.max(1, Math.round(sourceWidth * scale)),
        height: Math.max(1, Math.round(sourceHeight * scale)),
        scale: scale
    };
}

function buildLevelSizes(rootWidth, rootHeight, tileSize, maxLevels) {
    var levels = [];
    var width = Math.max(1, Math.round(rootWidth));
    var height = Math.max(1, Math.round(rootHeight));
    var limit = clampNumber(maxLevels, 1, 12);
    for (var level = 0; level < limit; level += 1) {
        levels.push({
            level: level,
            width: width,
            height: height,
            scale: width / Math.max(1, rootWidth),
            cols: Math.max(1, Math.ceil(width / tileSize)),
            rows: Math.max(1, Math.ceil(height / tileSize))
        });
        if (Math.max(width, height) <= tileSize) break;
        width = Math.max(1, Math.ceil(width / 2));
        height = Math.max(1, Math.ceil(height / 2));
    }
    return levels;
}

async function canvasToBlob(canvas, mimeType, quality) {
    try {
        return await canvas.convertToBlob({
            type: mimeType,
            quality: quality
        });
    } catch (error) {
        if (mimeType === 'image/png') throw error;
        return canvas.convertToBlob({ type: 'image/png' });
    }
}

async function buildPreview(sourceBitmap, maxDimension, maxPixels, mimeType, quality) {
    var size = getSafeSize(
        sourceBitmap.width,
        sourceBitmap.height,
        maxDimension,
        maxPixels
    );
    var canvas = new OffscreenCanvas(size.width, size.height);
    var context = canvas.getContext('2d', { alpha: true });
    if (!context) throw new Error('MAP_LOD_PREVIEW_CONTEXT_UNAVAILABLE');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.clearRect(0, 0, size.width, size.height);
    context.drawImage(sourceBitmap, 0, 0, size.width, size.height);
    return {
        blob: await canvasToBlob(canvas, mimeType, quality),
        width: size.width,
        height: size.height,
        scale: size.scale
    };
}

async function buildPyramid(requestId, payload) {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') {
        throw new Error('MAP_LOD_WORKER_UNSUPPORTED');
    }
    var sourceBlob = payload && payload.blob;
    if (!(sourceBlob instanceof Blob)) throw new Error('MAP_LOD_SOURCE_BLOB_REQUIRED');
    var tileSize = Math.round(clampNumber(payload.tileSize, 256, 2048));
    var tileMimeType = String(payload.tileMimeType || 'image/webp').trim() || 'image/webp';
    var tileQuality = clampNumber(payload.tileQuality, 0.5, 1);
    var sourceBitmap = await createImageBitmap(sourceBlob);
    try {
        var originalWidth = Math.max(1, sourceBitmap.width || 1);
        var originalHeight = Math.max(1, sourceBitmap.height || 1);
        var rootSize = getSafeSize(
            originalWidth,
            originalHeight,
            payload.maxDimension,
            payload.maxPixels
        );
        var preview = await buildPreview(
            sourceBitmap,
            payload.previewMaxDimension,
            payload.previewMaxPixels,
            tileMimeType,
            tileQuality
        );
        var levelSizes = buildLevelSizes(
            rootSize.width,
            rootSize.height,
            tileSize,
            payload.maxLevels
        );
        var totalTiles = levelSizes.reduce(function (total, level) {
            return total + level.cols * level.rows;
        }, 0);
        var completedTiles = 0;
        var levels = [];
        var tileCanvas = new OffscreenCanvas(tileSize, tileSize);
        for (var levelIndex = 0; levelIndex < levelSizes.length; levelIndex += 1) {
            var level = levelSizes[levelIndex];
            var tiles = [];
            for (var row = 0; row < level.rows; row += 1) {
                for (var col = 0; col < level.cols; col += 1) {
                    var tileX = col * tileSize;
                    var tileY = row * tileSize;
                    var tileWidth = Math.min(tileSize, level.width - tileX);
                    var tileHeight = Math.min(tileSize, level.height - tileY);
                    tileCanvas.width = tileWidth;
                    tileCanvas.height = tileHeight;
                    var tileContext = tileCanvas.getContext('2d', { alpha: true });
                    if (!tileContext) throw new Error('MAP_LOD_TILE_CONTEXT_UNAVAILABLE');
                    tileContext.imageSmoothingEnabled = true;
                    tileContext.imageSmoothingQuality = 'high';
                    tileContext.clearRect(0, 0, tileWidth, tileHeight);
                    var sourceX = (tileX / level.width) * originalWidth;
                    var sourceY = (tileY / level.height) * originalHeight;
                    var sourceTileWidth = (tileWidth / level.width) * originalWidth;
                    var sourceTileHeight = (tileHeight / level.height) * originalHeight;
                    tileContext.drawImage(
                        sourceBitmap,
                        sourceX,
                        sourceY,
                        sourceTileWidth,
                        sourceTileHeight,
                        0,
                        0,
                        tileWidth,
                        tileHeight
                    );
                    var tileBlob = await canvasToBlob(tileCanvas, tileMimeType, tileQuality);
                    tiles.push({
                        col: col,
                        row: row,
                        x: tileX,
                        y: tileY,
                        width: tileWidth,
                        height: tileHeight,
                        mimeType: String(tileBlob.type || tileMimeType || 'image/webp'),
                        bytes: Math.max(0, Number(tileBlob.size) || 0),
                        blob: tileBlob
                    });
                    completedTiles += 1;
                    if (completedTiles === totalTiles || completedTiles % 4 === 0) {
                        self.postMessage({
                            type: 'build-progress',
                            requestId: requestId,
                            completed: completedTiles,
                            total: totalTiles
                        });
                    }
                }
            }
            levels.push({
                level: level.level,
                width: level.width,
                height: level.height,
                scale: level.scale,
                cols: level.cols,
                rows: level.rows,
                tiles: tiles
            });
        }
        self.postMessage({
            type: 'build-result',
            requestId: requestId,
            previewBlob: preview.blob,
            previewWidth: preview.width,
            previewHeight: preview.height,
            pyramid: {
                version: 1,
                tileSize: tileSize,
                originalWidth: originalWidth,
                originalHeight: originalHeight,
                sourceWidth: rootSize.width,
                sourceHeight: rootSize.height,
                sourceScale: rootSize.scale,
                levels: levels
            }
        });
    } finally {
        try {
            sourceBitmap.close();
        } catch (error) {
        }
    }
}

async function decodeTile(requestId, payload) {
    if (typeof createImageBitmap !== 'function') {
        throw new Error('MAP_LOD_DECODE_UNSUPPORTED');
    }
    var blob = payload && payload.blob;
    if (!(blob instanceof Blob)) throw new Error('MAP_LOD_TILE_BLOB_REQUIRED');
    var bitmap = await createImageBitmap(blob);
    self.postMessage({
        type: 'decode-result',
        requestId: requestId,
        width: bitmap.width,
        height: bitmap.height,
        bitmap: bitmap
    }, [bitmap]);
}

self.addEventListener('message', function (event) {
    var message = event && event.data || {};
    var requestId = String(message.requestId || '');
    var type = String(message.type || '');
    var operation = type === 'build'
        ? buildPyramid(requestId, message)
        : type === 'decode'
            ? decodeTile(requestId, message)
            : Promise.reject(new Error('MAP_LOD_WORKER_UNKNOWN_MESSAGE'));
    Promise.resolve(operation).catch(function (error) {
        self.postMessage({
            type: type === 'build' ? 'build-error' : 'decode-error',
            requestId: requestId,
            error: String(error && error.message || error || 'MAP_LOD_WORKER_FAILED')
        });
    });
});
