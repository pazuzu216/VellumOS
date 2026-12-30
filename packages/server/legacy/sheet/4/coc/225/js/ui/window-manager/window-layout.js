(function (global) {
    'use strict';

    const modules = global.VellumWindowModules = global.VellumWindowModules || {};
    let installedApi = null;

    modules.windowLayout = Object.freeze({
        install: function (context) {
            if (installedApi) return installedApi;
            context = context || {};
            const panelIds = Array.isArray(context.panelIds) ? context.panelIds : [];
            const characterSheetAspect = 1 / 1.6;
            const monsterSheetAspect = 3840 / 2403;
            const targetCellAspect = 1.45;

            function finiteNumber(value, fallback) {
                var number = Number(value);
                return Number.isFinite(number) ? number : fallback;
            }

            function normalizeBounds(bounds) {
                var input = bounds || {};
                return {
                    x: Math.round(finiteNumber(input.x, 0)),
                    y: Math.round(finiteNumber(input.y, 0)),
                    width: Math.max(1, Math.round(finiteNumber(input.width, 1))),
                    height: Math.max(1, Math.round(finiteNumber(input.height, 1)))
                };
            }

            function isSheet(panel) {
                return !!(panel && (
                    panel.id === 'sheetContainerFront' ||
                    panel.id === 'sheetContainerBack' ||
                    panel.id === 'sheetContainerMonster'
                ));
            }

            function getSheetImageAspectRatio(panel) {
                if (!panel || typeof panel.querySelector !== 'function') return null;
                var image = panel.querySelector('.sheet-page.active .sheet-background img') ||
                    panel.querySelector('.sheet-background img');
                if (!image) return null;
                var width = finiteNumber(image.naturalWidth, finiteNumber(image.clientWidth, 0));
                var height = finiteNumber(image.naturalHeight, finiteNumber(image.clientHeight, 0));
                return width > 10 && height > 10 ? width / height : null;
            }

            function getPreferredAspectRatio(panel) {
                var measured = getSheetImageAspectRatio(panel);
                if (panel && panel.id === 'sheetContainerMonster') {
                    return measured && measured > 0.1 && measured < 6 ? measured : monsterSheetAspect;
                }
                if (isSheet(panel)) {
                    return measured && measured > 0.1 && measured < 3.5 ? measured : characterSheetAspect;
                }
                return targetCellAspect;
            }

            function getSheetHeaderHeight(panel) {
                if (!panel || typeof panel.querySelector !== 'function') return 50;
                var header = panel.querySelector('.sheet-header');
                var height = header && finiteNumber(header.offsetHeight, 0);
                return height > 0 && height < 200 ? height : 50;
            }

            function fitSheetPanelInCell(panel, cell) {
                var headerHeight = Math.min(getSheetHeaderHeight(panel), Math.max(0, Math.floor(cell.height * 0.3)));
                var imageHeight = Math.max(1, cell.height - headerHeight);
                var aspect = getPreferredAspectRatio(panel);
                var width;
                var height;
                if (cell.width / imageHeight > aspect) {
                    height = imageHeight;
                    width = height * aspect;
                } else {
                    width = cell.width;
                    height = width / aspect;
                }
                var panelWidth = Math.max(1, Math.min(cell.width, Math.floor(width)));
                var panelHeight = Math.max(1, Math.min(cell.height, Math.floor(headerHeight + height)));
                return {
                    panel: panel,
                    x: Math.round(cell.x + (cell.width - panelWidth) / 2),
                    y: Math.round(cell.y + (cell.height - panelHeight) / 2),
                    width: panelWidth,
                    height: panelHeight,
                    _tileForceFullHeight: panelHeight >= cell.height - 2
                };
            }

            function placementForCell(panel, cell) {
                if (isSheet(panel)) return fitSheetPanelInCell(panel, cell);
                return {
                    panel: panel,
                    x: cell.x,
                    y: cell.y,
                    width: cell.width,
                    height: cell.height
                };
            }

            function partitionLength(total, count, gap) {
                var safeCount = Math.max(1, count);
                var available = Math.max(safeCount, total - Math.max(0, safeCount - 1) * gap);
                var base = Math.floor(available / safeCount);
                var remainder = available - base * safeCount;
                var lengths = [];
                for (var i = 0; i < safeCount; i += 1) {
                    lengths.push(base + (i < remainder ? 1 : 0));
                }
                return lengths;
            }

            function splitRow(bounds, count, gap) {
                var widths = partitionLength(bounds.width, count, gap);
                var cells = [];
                var x = bounds.x;
                widths.forEach(function (width) {
                    cells.push({ x: x, y: bounds.y, width: width, height: bounds.height });
                    x += width + gap;
                });
                return cells;
            }

            function splitColumn(bounds, count, gap) {
                var heights = partitionLength(bounds.height, count, gap);
                var cells = [];
                var y = bounds.y;
                heights.forEach(function (height) {
                    cells.push({ x: bounds.x, y: y, width: bounds.width, height: height });
                    y += height + gap;
                });
                return cells;
            }

            function buildThreePanelCells(bounds, gap) {
                if (bounds.width / bounds.height >= 1.1) {
                    var usableWidth = Math.max(2, bounds.width - gap);
                    var masterWidth = Math.max(1, Math.round(usableWidth * 0.58));
                    var stackBounds = {
                        x: bounds.x + masterWidth + gap,
                        y: bounds.y,
                        width: Math.max(1, usableWidth - masterWidth),
                        height: bounds.height
                    };
                    return [{ x: bounds.x, y: bounds.y, width: masterWidth, height: bounds.height }]
                        .concat(splitColumn(stackBounds, 2, gap));
                }
                var usableHeight = Math.max(2, bounds.height - gap);
                var masterHeight = Math.max(1, Math.round(usableHeight * 0.56));
                var lowerBounds = {
                    x: bounds.x,
                    y: bounds.y + masterHeight + gap,
                    width: bounds.width,
                    height: Math.max(1, usableHeight - masterHeight)
                };
                return [{ x: bounds.x, y: bounds.y, width: bounds.width, height: masterHeight }]
                    .concat(splitRow(lowerBounds, 2, gap));
            }

            function chooseColumnCount(count, bounds, gap) {
                var bestColumns = 1;
                var bestScore = Infinity;
                for (var columns = 1; columns <= count; columns += 1) {
                    var rows = Math.ceil(count / columns);
                    var cellWidth = (bounds.width - Math.max(0, columns - 1) * gap) / columns;
                    var cellHeight = (bounds.height - Math.max(0, rows - 1) * gap) / rows;
                    if (cellWidth <= 0 || cellHeight <= 0) continue;
                    var aspectPenalty = Math.abs(Math.log((cellWidth / cellHeight) / targetCellAspect));
                    var emptyPenalty = ((rows * columns) - count) / count * 0.55;
                    var widthPenalty = Math.max(0, 220 - cellWidth) / 220;
                    var heightPenalty = Math.max(0, 150 - cellHeight) / 150;
                    var score = aspectPenalty + emptyPenalty + (widthPenalty + heightPenalty) * 4;
                    if (score < bestScore - 0.0001) {
                        bestScore = score;
                        bestColumns = columns;
                    }
                }
                return bestColumns;
            }

            function balancedRowCounts(count, columns) {
                var rows = Math.ceil(count / columns);
                var base = Math.floor(count / rows);
                var remainder = count - base * rows;
                var counts = [];
                for (var row = 0; row < rows; row += 1) {
                    counts.push(base + (row < remainder ? 1 : 0));
                }
                return counts;
            }

            function buildGridCells(count, bounds, gap) {
                var columns = chooseColumnCount(count, bounds, gap);
                var rowCounts = balancedRowCounts(count, columns);
                var rowBounds = splitColumn(bounds, rowCounts.length, gap);
                var cells = [];
                rowCounts.forEach(function (rowCount, index) {
                    cells = cells.concat(splitRow(rowBounds[index], rowCount, gap));
                });
                return cells;
            }

            function buildAdaptiveTilingLayout(panels, bounds, gap) {
                var orderedPanels = Array.isArray(panels) ? panels.filter(Boolean) : [];
                if (!orderedPanels.length) return [];
                bounds = normalizeBounds(bounds);
                gap = Math.max(0, Math.min(Math.round(finiteNumber(gap, 8)), Math.floor(Math.min(bounds.width, bounds.height) / 4)));
                var cells;
                if (orderedPanels.length === 1) {
                    cells = [bounds];
                } else if (orderedPanels.length === 2) {
                    cells = bounds.width / bounds.height >= 1.1
                        ? splitRow(bounds, 2, gap)
                        : splitColumn(bounds, 2, gap);
                } else if (orderedPanels.length === 3) {
                    cells = buildThreePanelCells(bounds, gap);
                } else {
                    cells = buildGridCells(orderedPanels.length, bounds, gap);
                }
                return orderedPanels.map(function (panel, index) {
                    return placementForCell(panel, cells[index]);
                });
            }

            function rectanglesOverlap(left, right) {
                return !(left.x + left.width <= right.x ||
                    right.x + right.width <= left.x ||
                    left.y + left.height <= right.y ||
                    right.y + right.height <= left.y);
            }

            function isTilePanelVisible(panel) {
                if (!panel || panel.isConnected === false) return false;
                if (panel.dataset && (
                    panel.dataset.vellumTile === 'ignore' ||
                    panel.dataset.vellumOverlay === 'true' ||
                    panel.dataset.vellumBackground === 'true'
                )) return false;
                if (panel.classList && (
                    panel.classList.contains('workspace-hidden') ||
                    panel.classList.contains('minimized') ||
                    panel.classList.contains('wg-widget') ||
                    panel.classList.contains('desktop-widget')
                )) return false;
                if (panel._minimizeState && panel._minimizeState.isMinimized) return false;
                if (panel.id && typeof global.isPanelPoppedOut === 'function' && global.isPanelPoppedOut(panel.id)) return false;
                var style = typeof global.getComputedStyle === 'function' ? global.getComputedStyle(panel) : panel.style;
                if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
                if (typeof panel.getBoundingClientRect === 'function') {
                    var rect = panel.getBoundingClientRect();
                    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
                }
                return true;
            }

            function collectTileablePanels() {
                var seen = new Set();
                var panels = [];
                function addPanel(panel) {
                    if (!panel || seen.has(panel) || !isTilePanelVisible(panel)) return;
                    seen.add(panel);
                    panels.push(panel);
                }

                if (typeof global.getCyclablePanels === 'function') {
                    global.getCyclablePanels().forEach(addPanel);
                }
                if (global.document) {
                    panelIds.forEach(function (id) { addPanel(global.document.getElementById(id)); });
                    global.document.querySelectorAll(
                        '.notepad-panel, .paint-panel, .web-browser-panel, .documents-panel, #documentsPanel, ' +
                        '.file-manager-panel, .sheet-container, .media-player-panel, #wizardSidebar, .app-host-panel, .am-panel'
                    ).forEach(addPanel);
                }
                return panels;
            }

            global.buildAdaptiveTilingLayout = buildAdaptiveTilingLayout;
            global.collectTileablePanels = collectTileablePanels;
            installedApi = Object.freeze({
                buildAdaptiveLayout: buildAdaptiveTilingLayout,
                collectTileablePanels: collectTileablePanels,
                isPanelVisible: isTilePanelVisible,
                rectanglesOverlap: rectanglesOverlap
            });
            return installedApi;
        }
    });
})(window);
