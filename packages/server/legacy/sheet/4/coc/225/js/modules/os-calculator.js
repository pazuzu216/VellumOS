(function () {
    'use strict';

    var STORAGE_KEY = 'coc_os_calculator_state_v1';
    var MAX_HISTORY = 30;
    var DEFAULT_REGRESSION_SAMPLE = '0,0\n1,1.1\n2,1.9';
    var MODE_ORDER = ['standard', 'scientific', 'programmer', 'graphing', 'date', 'units'];
    var MODE_META = {
        standard: { name: 'Standard', hint: 'Core arithmetic', description: 'Fast arithmetic with history, Ans, and memory registers.' },
        scientific: { name: 'Scientific', hint: 'Functions and constants', description: 'Extended math with functions, powers, roots, logarithms, and angle control.' },
        programmer: { name: 'Programmer', hint: 'Bits and bases', description: 'Bitwise integer math with base switching, word sizes, and signed or unsigned views.' },
        graphing: { name: 'Graphing', hint: '2D analysis', description: 'Plot Cartesian, parametric, and polar functions with numeric analysis and regression.' },
        date: { name: 'Date', hint: 'Calendar helpers', description: 'Compare dates, add durations, and inspect weekday and ISO week information.' },
        units: { name: 'Unit Conversion', hint: 'Engineering tables', description: 'Convert across practical categories including temperature, pressure, angle, and data.' }
    };
    var GRAPH_COLORS = ['#60a5fa', '#34d399', '#f59e0b', '#f472b6', '#a78bfa', '#f87171'];
    var state = createDefaultState();
    var panel = null;
    var contentRoot = null;
    var graphCanvas = null;
    var graphTraceEl = null;
    var graphResizeObserver = null;
    var graphCanvasBound = null;
    var saveTimer = null;
    var deferredRenderTimer = null;
    var dragState = { active: false, lastX: 0, lastY: 0 };
    var UNIT_CATEGORIES = buildUnitCategories();

    function buildUnitCategories() {
        return {
            length: { label: 'Length', units: { mm: factorUnit('Millimeter', 0.001), cm: factorUnit('Centimeter', 0.01), m: factorUnit('Meter', 1), km: factorUnit('Kilometer', 1000), in: factorUnit('Inch', 0.0254), ft: factorUnit('Foot', 0.3048), yd: factorUnit('Yard', 0.9144), mi: factorUnit('Mile', 1609.344), nmi: factorUnit('Nautical Mile', 1852) } },
            area: { label: 'Area', units: { mm2: factorUnit('Square Millimeter', 0.000001), cm2: factorUnit('Square Centimeter', 0.0001), m2: factorUnit('Square Meter', 1), ha: factorUnit('Hectare', 10000), km2: factorUnit('Square Kilometer', 1000000), ft2: factorUnit('Square Foot', 0.09290304), acre: factorUnit('Acre', 4046.8564224), mi2: factorUnit('Square Mile', 2589988.110336) } },
            volume: { label: 'Volume', units: { ml: factorUnit('Milliliter', 0.001), l: factorUnit('Liter', 1), m3: factorUnit('Cubic Meter', 1000), tsp: factorUnit('Teaspoon', 0.00492892159375), tbsp: factorUnit('Tablespoon', 0.01478676478125), cup: factorUnit('Cup', 0.2365882365), pint: factorUnit('Pint', 0.473176473), gal: factorUnit('US Gallon', 3.785411784) } },
            mass: { label: 'Mass', units: { mg: factorUnit('Milligram', 0.000001), g: factorUnit('Gram', 0.001), kg: factorUnit('Kilogram', 1), tonne: factorUnit('Metric Tonne', 1000), oz: factorUnit('Ounce', 0.028349523125), lb: factorUnit('Pound', 0.45359237), st: factorUnit('Stone', 6.35029318) } },
            temperature: { label: 'Temperature', units: { C: transformUnit('Celsius', function (v) { return v; }, function (v) { return v; }), F: transformUnit('Fahrenheit', function (v) { return (v - 32) * 5 / 9; }, function (v) { return (v * 9 / 5) + 32; }), K: transformUnit('Kelvin', function (v) { return v - 273.15; }, function (v) { return v + 273.15; }), R: transformUnit('Rankine', function (v) { return (v - 491.67) * 5 / 9; }, function (v) { return (v * 9 / 5) + 491.67; }) } },
            speed: { label: 'Speed', units: { 'm/s': factorUnit('Meters per Second', 1), 'km/h': factorUnit('Kilometers per Hour', 0.2777777777777778), mph: factorUnit('Miles per Hour', 0.44704), knot: factorUnit('Knot', 0.5144444444444445), 'ft/s': factorUnit('Feet per Second', 0.3048) } },
            time: { label: 'Time', units: { ms: factorUnit('Millisecond', 0.001), s: factorUnit('Second', 1), min: factorUnit('Minute', 60), h: factorUnit('Hour', 3600), day: factorUnit('Day', 86400), week: factorUnit('Week', 604800) } },
            energy: { label: 'Energy', units: { J: factorUnit('Joule', 1), kJ: factorUnit('Kilojoule', 1000), cal: factorUnit('Calorie', 4.184), kcal: factorUnit('Kilocalorie', 4184), Wh: factorUnit('Watt-hour', 3600), kWh: factorUnit('Kilowatt-hour', 3600000), eV: factorUnit('Electron Volt', 1.602176634e-19) } },
            pressure: { label: 'Pressure', units: { Pa: factorUnit('Pascal', 1), kPa: factorUnit('Kilopascal', 1000), bar: factorUnit('Bar', 100000), atm: factorUnit('Atmosphere', 101325), psi: factorUnit('PSI', 6894.757293168), torr: factorUnit('Torr', 133.3223684211) } },
            data: { label: 'Data', units: { B: factorUnit('Byte', 1), KB: factorUnit('Kilobyte', 1000), MB: factorUnit('Megabyte', 1000000), GB: factorUnit('Gigabyte', 1000000000), TB: factorUnit('Terabyte', 1000000000000), KiB: factorUnit('Kibibyte', 1024), MiB: factorUnit('Mebibyte', 1048576), GiB: factorUnit('Gibibyte', 1073741824) } },
            angle: { label: 'Angle', units: { deg: factorUnit('Degree', Math.PI / 180), rad: factorUnit('Radian', 1), grad: factorUnit('Gradian', Math.PI / 200), turn: factorUnit('Turn', Math.PI * 2), arcmin: factorUnit('Arcminute', Math.PI / 10800), arcsec: factorUnit('Arcsecond', Math.PI / 648000) } }
        };
    }

    function factorUnit(label, factor) {
        return { label: label, toBase: function (value) { return value * factor; }, fromBase: function (value) { return value / factor; } };
    }

    function transformUnit(label, toBase, fromBase) {
        return { label: label, toBase: toBase, fromBase: fromBase };
    }

    function createDefaultGraphRow(index, type) {
        var rowType = type || 'cartesian';
        var seed = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        if (rowType === 'parametric') return { id: 'row-' + seed, label: 'p' + index, type: rowType, enabled: true, color: GRAPH_COLORS[(index - 1) % GRAPH_COLORS.length], exprA: 'cos(t)', exprB: 'sin(t)' };
        if (rowType === 'polar') return { id: 'row-' + seed, label: 'r' + index, type: rowType, enabled: true, color: GRAPH_COLORS[(index - 1) % GRAPH_COLORS.length], exprA: '2 + sin(theta)', exprB: '' };
        return { id: 'row-' + seed, label: 'f' + index, type: rowType, enabled: true, color: GRAPH_COLORS[(index - 1) % GRAPH_COLORS.length], exprA: index === 1 ? 'sin(x)' : '', exprB: '' };
    }

    function createDefaultState() {
        return {
            version: 1,
            activeMode: 'standard',
            global: { ans: 0, memory: 0, angleMode: 'DEG' },
            standard: { expression: '', history: [] },
            scientific: { expression: 'sin(pi / 4) ^ 2 + cos(pi / 4) ^ 2', history: [] },
            programmer: { expression: '', history: [], base: 'DEC', wordSize: 32, signed: false, lastResult: '0' },
            graphing: { rows: [createDefaultGraphRow(1, 'cartesian')], view: { xMin: -10, xMax: 10, yMin: -10, yMax: 10 }, tableStep: 1, selectedRowId: '', traceMessage: '', dataset: '', datasetSeeded: false, regressionType: 'linear', regressionResult: null, history: [] },
            date: { diffStart: '', diffEnd: '', offsetBase: '', offsetAmount: '7', offsetUnit: 'days', helperDate: '', lastDiffResult: '', lastOffsetResult: '', history: [] },
            units: { category: 'length', fromUnit: 'm', toUnit: 'ft', value: '1', result: '', history: [] },
            meta: { panelMigrated: false }
        };
    }

    function normalizeHistory(history) {
        if (!Array.isArray(history)) return [];
        return history.slice(0, MAX_HISTORY).map(function (entry) {
            if (typeof entry === 'string') return { label: entry, result: '', timestamp: Date.now(), meta: '' };
            return Object.assign({ label: '', result: '', timestamp: Date.now(), meta: '' }, entry || {});
        });
    }

    function ensureStateShape(raw) {
        var next = createDefaultState();
        if (!raw || typeof raw !== 'object') return next;
        next.activeMode = MODE_META[raw.activeMode] ? raw.activeMode : next.activeMode;
        next.global = Object.assign({}, next.global, raw.global || {});
        next.standard = Object.assign({}, next.standard, raw.standard || {});
        next.scientific = Object.assign({}, next.scientific, raw.scientific || {});
        next.programmer = Object.assign({}, next.programmer, raw.programmer || {});
        next.graphing = Object.assign({}, next.graphing, raw.graphing || {});
        next.graphing.view = Object.assign({}, next.graphing.view, (raw.graphing && raw.graphing.view) || {});
        next.graphing.rows = Array.isArray(raw.graphing && raw.graphing.rows) && raw.graphing.rows.length ? raw.graphing.rows.map(function (row, index) { return Object.assign({}, createDefaultGraphRow(index + 1, row && row.type), row || {}); }) : next.graphing.rows;
        next.date = Object.assign({}, next.date, raw.date || {});
        next.units = Object.assign({}, next.units, raw.units || {});
        next.meta = Object.assign({}, next.meta, raw.meta || {});
        next.standard.history = normalizeHistory(next.standard.history);
        next.scientific.history = normalizeHistory(next.scientific.history);
        next.programmer.history = normalizeHistory(next.programmer.history);
        next.graphing.history = normalizeHistory(next.graphing.history);
        next.date.history = normalizeHistory(next.date.history);
        next.units.history = normalizeHistory(next.units.history);
        if (!next.graphing.selectedRowId && next.graphing.rows[0]) next.graphing.selectedRowId = next.graphing.rows[0].id;
        next.global.angleMode = String(next.global.angleMode || 'DEG').toUpperCase() === 'RAD' ? 'RAD' : 'DEG';
        next.programmer.base = ['BIN', 'OCT', 'DEC', 'HEX'].indexOf(String(next.programmer.base || 'DEC').toUpperCase()) === -1 ? 'DEC' : String(next.programmer.base).toUpperCase();
        next.programmer.wordSize = [8, 16, 32, 64].indexOf(Number(next.programmer.wordSize)) === -1 ? 32 : Number(next.programmer.wordSize);
        next.programmer.signed = !!next.programmer.signed;
        if (!UNIT_CATEGORIES[next.units.category]) next.units.category = 'length';
        syncUnitSelections(next.units);
        return next;
    }

    function getStorage() {
        if (window.appStorage) return window.appStorage;
        return {
            getItem: function (key) { try { return localStorage.getItem(key); } catch (error) { return null; } },
            setItem: function (key, value) { try { localStorage.setItem(key, value); } catch (error) {} },
            flush: function () { return Promise.resolve(); },
            ready: Promise.resolve()
        };
    }

    function waitForStorage() {
        var storage = getStorage();
        return storage.ready ? storage.ready : Promise.resolve();
    }

    function readState() {
        var raw = null;
        try { raw = getStorage().getItem(STORAGE_KEY); } catch (error) { raw = null; }
        if (!raw) return null;
        try { return JSON.parse(raw); } catch (error) { return null; }
    }

    function saveStateNow() {
        try { getStorage().setItem(STORAGE_KEY, JSON.stringify(state)); } catch (error) {}
        if (getStorage().flush) return Promise.resolve(getStorage().flush());
        return Promise.resolve();
    }

    function scheduleSave() {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(function () { saveTimer = null; saveStateNow(); }, 180);
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function formatTimestamp(ts) {
        try { return new Date(ts).toLocaleString(); } catch (error) { return ''; }
    }

    function formatNumber(value) {
        if (typeof value !== 'number' || !isFinite(value)) return 'Error';
        if (Math.abs(value) < 1e-12) return '0';
        if (Math.abs(value) >= 1e12 || Math.abs(value) < 1e-6) return value.toExponential(8).replace(/0+e/, 'e').replace(/\.e/, 'e');
        return Number(value.toPrecision(12)).toString();
    }

    function renderModeButtons() {
        return MODE_ORDER.map(function (mode) {
            return '<button type="button" class="os-calc-mode-btn" data-mode="' + mode + '"><span class="os-calc-mode-name">' + escapeHtml(MODE_META[mode].name) + '</span><span class="os-calc-mode-hint">' + escapeHtml(MODE_META[mode].hint) + '</span></button>';
        }).join('');
    }

    function buildShellMarkup() {
        return '' +
            '<div class="os-calc-shell">' +
            '<aside class="os-calc-sidebar">' +
            '<div class="os-calc-brand"><div class="os-calc-brand-title">VellumOS Utility</div><div class="os-calc-brand-subtitle">Calculator</div></div>' +
            '<div class="os-calc-mode-list" id="osCalcModeList">' + renderModeButtons() + '</div>' +
            '<div class="os-calc-sidebar-metrics">' +
            '<div class="os-calc-metric"><span class="os-calc-metric-label">Ans</span><strong id="osCalcAnsRail">0</strong></div>' +
            '<div class="os-calc-metric"><span class="os-calc-metric-label">Memory</span><strong id="osCalcMemoryRail">0</strong></div>' +
            '<div class="os-calc-metric"><span class="os-calc-metric-label">Angle</span><strong id="osCalcAngleRail">DEG</strong></div>' +
            '</div></aside>' +
            '<div class="os-calc-main">' +
            '<div class="os-calc-topbar"><div><div class="os-calc-mode-kicker">One calculator window, six tools</div><h4 id="osCalcModeTitle"></h4><p class="os-calc-mode-description" id="osCalcModeDescription"></p></div><div class="os-calc-top-actions"><button type="button" class="os-calc-chip" id="osCalcAngleToggle">DEG</button><button type="button" class="os-calc-chip" data-calc-action="memory-recall">MR</button><button type="button" class="os-calc-chip" id="osCalcResetAllBtn">Reset State</button></div></div>' +
            '<div class="os-calc-panels">' +
            '<section class="os-calc-mode-panel" id="osCalcGeneralPanel"></section>' +
            '<section class="os-calc-mode-panel" id="osCalcGraphPanel" hidden></section>' +
            '<section class="os-calc-mode-panel" id="osCalcDatePanel" hidden></section>' +
            '<section class="os-calc-mode-panel" id="osCalcUnitsPanel" hidden></section>' +
            '</div></div></div>';
    }

    function initializeShell() {
        panel = document.getElementById('calculatorPanel');
        if (!panel) return;
        var header = panel.querySelector('.calculator-header h3');
        if (header) header.innerHTML = '<img class="panel-title-icon" src="icons/menu/calculator.svg" alt="">Calculator';
        var content = panel.querySelector('.calculator-content');
        if (!content) return;
        content.innerHTML = buildShellMarkup();
        contentRoot = content;
        graphCanvas = null;
        graphTraceEl = null;
    }

    var STANDARD_KEYPAD = [
        [buttonDef('7', '7'), buttonDef('8', '8'), buttonDef('9', '9'), buttonDef('/', ' / ', 'os-calc-key-op')],
        [buttonDef('4', '4'), buttonDef('5', '5'), buttonDef('6', '6'), buttonDef('*', ' * ', 'os-calc-key-op')],
        [buttonDef('1', '1'), buttonDef('2', '2'), buttonDef('3', '3'), buttonDef('-', ' - ', 'os-calc-key-op')],
        [buttonDef('0', '0'), buttonDef('.', '.'), buttonDef('%', '%', 'os-calc-key-op'), buttonDef('+', ' + ', 'os-calc-key-op')],
        [buttonDef('(', '('), buttonDef(')', ')'), buttonDef('Ans', 'Ans', 'os-calc-key-fn'), actionButton('=', 'calculate-expression', 'os-calc-key-accent')],
        [actionButton('CE', 'clear-expression', 'os-calc-key-op'), actionButton('?', 'backspace-expression', 'os-calc-key-op'), buttonDef('mod', ' mod ', 'os-calc-key-fn'), actionButton('Use Ans', 'append-result', 'os-calc-key-fn')]
    ];
    var SCIENTIFIC_KEYPAD = [
        [buttonDef('sin', 'sin(', 'os-calc-key-fn'), buttonDef('cos', 'cos(', 'os-calc-key-fn'), buttonDef('tan', 'tan(', 'os-calc-key-fn'), buttonDef('^', ' ^ ', 'os-calc-key-op')],
        [buttonDef('asin', 'asin(', 'os-calc-key-fn'), buttonDef('acos', 'acos(', 'os-calc-key-fn'), buttonDef('atan', 'atan(', 'os-calc-key-fn'), buttonDef('sqrt', 'sqrt(', 'os-calc-key-fn')],
        [buttonDef('log', 'log(', 'os-calc-key-fn'), buttonDef('ln', 'ln(', 'os-calc-key-fn'), buttonDef('exp', 'exp(', 'os-calc-key-fn'), buttonDef('abs', 'abs(', 'os-calc-key-fn')],
        [buttonDef('p', 'pi', 'os-calc-key-fn'), buttonDef('e', 'e', 'os-calc-key-fn'), buttonDef('!', '!', 'os-calc-key-fn'), buttonDef('round', 'round(', 'os-calc-key-fn')]
    ];
    var PROGRAMMER_KEYPAD = [
        [buttonDef('A', 'A'), buttonDef('B', 'B'), buttonDef('C', 'C'), buttonDef('AND', ' AND ', 'os-calc-key-op')],
        [buttonDef('D', 'D'), buttonDef('E', 'E'), buttonDef('F', 'F'), buttonDef('OR', ' OR ', 'os-calc-key-op')],
        [buttonDef('7', '7'), buttonDef('8', '8'), buttonDef('9', '9'), buttonDef('XOR', ' XOR ', 'os-calc-key-op')],
        [buttonDef('4', '4'), buttonDef('5', '5'), buttonDef('6', '6'), buttonDef('<<', ' << ', 'os-calc-key-op')],
        [buttonDef('1', '1'), buttonDef('2', '2'), buttonDef('3', '3'), buttonDef('>>', ' >> ', 'os-calc-key-op')],
        [buttonDef('0', '0'), buttonDef('(', '('), buttonDef(')', ')'), buttonDef('NOT', ' NOT ', 'os-calc-key-op')],
        [buttonDef('+', ' + ', 'os-calc-key-op'), buttonDef('-', ' - ', 'os-calc-key-op'), buttonDef('*', ' * ', 'os-calc-key-op'), buttonDef('/', ' / ', 'os-calc-key-op')],
        [buttonDef('%', ' % ', 'os-calc-key-op'), actionButton('?', 'backspace-expression', 'os-calc-key-op'), actionButton('CE', 'clear-expression', 'os-calc-key-op'), actionButton('=', 'calculate-expression', 'os-calc-key-accent')]
    ];

    function buttonDef(label, insert, className) {
        return { label: label, insert: insert, className: className || '' };
    }

    function actionButton(label, action, className) {
        return { label: label, action: action, className: className || '' };
    }

    function installGlobalOverrides() {
        window.toggleCalculatorPanel = toggleCalculatorPanel;
        window.evaluateExpression = evaluateScientificExpression;
        window.calculateExpression = calculateExpression;
        window.refreshHistory = renderHistory;
        window.clearHistory = clearCurrentHistory;
        window.addToHistory = function (label, result) { addHistoryEntry(state.activeMode, label, result); };
        window.getCalculatorStats = function () { return {}; };
        try {
            Object.defineProperty(window, 'calcHistory', {
                configurable: true,
                get: function () { return getCurrentHistory(); },
                set: function (value) {
                    var key = historyKeyForMode(state.activeMode);
                    state[key].history = normalizeHistory(value);
                    renderHistory();
                }
            });
        } catch (error) {
            window.calcHistory = getCurrentHistory();
        }
    }

    function bindShellEvents() {
        if (!contentRoot) return;
        contentRoot.addEventListener('click', onShellClick);
        contentRoot.addEventListener('keydown', onShellFieldKeydown);
        contentRoot.addEventListener('input', onShellInput);
        contentRoot.addEventListener('change', onShellChange);
        contentRoot.addEventListener('focusin', onShellFieldFocusChange, true);
        contentRoot.addEventListener('mouseup', onShellFieldSelectionChange, true);
        contentRoot.addEventListener('keyup', onShellFieldSelectionChange, true);
        contentRoot.addEventListener('select', onShellFieldSelectionChange, true);
        document.addEventListener('keydown', onGlobalKeydown);
        bindGraphCanvasEvents();
        window.addEventListener('mousemove', onGraphMouseDrag);
        window.addEventListener('mouseup', onGraphMouseUp);
        if (window.ResizeObserver && panel) {
            graphResizeObserver = new ResizeObserver(function () {
                if (state.activeMode === 'graphing') renderGraphCanvas();
            });
            graphResizeObserver.observe(panel);
        }
    }

    function bindGraphCanvasEvents() {
        graphCanvas = document.getElementById('osCalcGraphCanvas');
        graphTraceEl = document.getElementById('osCalcGraphTrace');
        if (!graphCanvas || graphCanvasBound === graphCanvas) return;
        graphCanvas.addEventListener('mousemove', onGraphMouseMove);
        graphCanvas.addEventListener('mouseleave', onGraphMouseLeave);
        graphCanvas.addEventListener('wheel', onGraphWheel, { passive: false });
        graphCanvas.addEventListener('mousedown', onGraphMouseDown);
        graphCanvasBound = graphCanvas;
    }

    function renderGeneralPanel() {
        var target = document.getElementById('osCalcGeneralPanel');
        if (!target) return;
        target.innerHTML = '' +
            '<div class="os-calc-general-grid">' +
            '<div class="os-calc-card os-calc-display-card">' +
            '<div class="os-calc-panel-header"><span class="os-calc-panel-title">Expression</span></div>' +
            '<div class="os-calc-display-meta"><span class="os-calc-meta-pill" id="osCalcAnsMeta"></span><span class="os-calc-meta-pill" id="osCalcMemoryMeta"></span><span class="os-calc-meta-pill" id="osCalcGeneralModeMeta"></span></div>' +
            '<textarea class="calc-expression os-calc-expression" id="calcExpression" rows="6" spellcheck="false"></textarea>' +
            '<div class="os-calc-display-actions"><button class="calc-btn" id="calculateBtn">= Calculate</button><button type="button" class="os-calc-secondary-btn" data-calc-action="clear-expression">Clear Entry</button><button type="button" class="os-calc-secondary-btn" data-calc-action="append-result">Use Result</button></div>' +
            '<div class="calc-result os-calc-result" id="calcExpressionResult"><strong>Result</strong><span id="calcResultValue">0</span></div>' +
            '<div class="os-calc-memory-row" style="margin-top:8px;"><button type="button" class="os-calc-secondary-btn" data-calc-action="memory-clear">MC</button><button type="button" class="os-calc-secondary-btn" data-calc-action="memory-recall">MR</button><button type="button" class="os-calc-secondary-btn" data-calc-action="memory-store">MS</button><button type="button" class="os-calc-secondary-btn" data-calc-action="memory-add">M+</button><button type="button" class="os-calc-secondary-btn" data-calc-action="memory-subtract">M-</button></div>' +
            '</div>' +
            '<div class="os-calc-card os-calc-keypad-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">Keypad</span><span id="osCalcKeypadLabel"></span></div><div class="os-calc-keypad" id="osCalcKeypad"></div></div>' +
            '<div class="os-calc-side-stack"><div class="os-calc-card os-calc-history-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">History</span><button class="os-calc-small-btn" id="clearHistory">Clear</button></div><div class="calc-history" id="calcHistory"></div></div><div class="os-calc-card os-calc-programmer-card" id="osCalcProgrammerCard" hidden><div class="os-calc-panel-header"><span class="os-calc-panel-title">Programmer View</span></div><div class="os-calc-programmer-section"><div class="os-calc-segmented" id="osCalcProgrammerBaseControls"><button type="button" data-prog-base="BIN">BIN</button><button type="button" data-prog-base="OCT">OCT</button><button type="button" data-prog-base="DEC">DEC</button><button type="button" data-prog-base="HEX">HEX</button></div><div class="os-calc-segmented" id="osCalcProgrammerWordControls"><button type="button" data-prog-word="8">8-bit</button><button type="button" data-prog-word="16">16-bit</button><button type="button" data-prog-word="32">32-bit</button><button type="button" data-prog-word="64">64-bit</button></div><label class="os-calc-checkbox"><input type="checkbox" id="osCalcProgrammerSigned"> Signed decimal display</label><div class="os-calc-programmer-values" id="osCalcProgrammerValues"></div><div class="os-calc-bit-grid" id="osCalcBitGrid"></div></div></div></div>' +
            '</div>';
    }

    function renderGraphPanelFrame() {
        var target = document.getElementById('osCalcGraphPanel');
        if (!target) return;
        target.innerHTML = '' +
            '<div class="os-calc-graph-layout">' +
            '<div class="os-calc-card os-calc-graph-controls">' +
            '<div class="os-calc-panel-header"><span class="os-calc-panel-title">Functions</span><div class="os-calc-graph-row-actions"><button type="button" class="os-calc-graph-add-btn" data-graph-add="cartesian">+ Cartesian</button><button type="button" class="os-calc-graph-add-btn" data-graph-add="parametric">+ Parametric</button><button type="button" class="os-calc-graph-add-btn" data-graph-add="polar">+ Polar</button></div></div>' +
            '<div class="os-calc-graph-row-list" id="osCalcGraphRows"></div>' +
            '<div class="os-calc-panel-header" style="margin-top:8px;"><span class="os-calc-panel-title">Window</span><div class="os-calc-graph-tools"><button type="button" class="os-calc-outline-btn" id="osCalcGraphResetView">Reset View</button><button type="button" class="os-calc-outline-btn" id="osCalcGraphAnalyzeBtn">Analyze</button><button type="button" class="os-calc-action-btn" id="osCalcGraphRenderBtn">Redraw</button></div></div>' +
            '<div class="os-calc-graph-window-grid"><div class="os-calc-field"><label for="osCalcGraphXMin">x Min</label><input id="osCalcGraphXMin" type="number" step="any"></div><div class="os-calc-field"><label for="osCalcGraphXMax">x Max</label><input id="osCalcGraphXMax" type="number" step="any"></div><div class="os-calc-field"><label for="osCalcGraphYMin">y Min</label><input id="osCalcGraphYMin" type="number" step="any"></div><div class="os-calc-field"><label for="osCalcGraphYMax">y Max</label><input id="osCalcGraphYMax" type="number" step="any"></div></div>' +
            '<div class="os-calc-graph-canvas-wrap" style="margin-top:8px;"><canvas id="osCalcGraphCanvas"></canvas><div class="os-calc-graph-trace" id="osCalcGraphTrace">Trace idle</div></div>' +
            '</div>' +
            '<div class="os-calc-side-stack"><div class="os-calc-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">Analysis</span></div><div class="os-calc-analysis-list" id="osCalcGraphAnalysis"></div></div><div class="os-calc-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">Table</span></div><div class="os-calc-inline-actions" style="margin-bottom:6px;"><div class="os-calc-field" style="flex:1 1 180px;"><label for="osCalcGraphTableRow">Function</label><select id="osCalcGraphTableRow"></select></div><div class="os-calc-field" style="width:104px;"><label for="osCalcGraphTableStep">Step</label><input id="osCalcGraphTableStep" type="number" step="any"></div></div><div class="os-calc-table-wrap" id="osCalcGraphTableWrap"></div></div><div class="os-calc-card os-calc-regression-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">Dataset Regression</span></div><div class="os-calc-field"><label for="osCalcDatasetInput">Pairs (x,y), one per line</label><textarea id="osCalcDatasetInput" rows="6" spellcheck="false" placeholder="Enter x,y pairs, one per line"></textarea></div><div class="os-calc-inline-actions"><div class="os-calc-field" style="flex:1 1 180px;"><label for="osCalcRegressionType">Fit Type</label><select id="osCalcRegressionType"><option value="linear">Linear</option><option value="quadratic">Quadratic</option><option value="exponential">Exponential</option><option value="logarithmic">Logarithmic</option><option value="power">Power</option></select></div><button type="button" class="os-calc-outline-btn" id="osCalcRegressionSampleBtn" style="align-self:end;">Sample</button><button type="button" class="os-calc-outline-btn" id="osCalcRegressionClearBtn" style="align-self:end;">Clear</button><button type="button" class="os-calc-convert-btn" id="osCalcRegressionFitBtn" style="align-self:end;">Fit</button></div><div class="os-calc-regression-summary" id="osCalcRegressionSummary"></div></div></div>' +
            '</div>';
    }

    function renderDatePanelFrame() {
        var target = document.getElementById('osCalcDatePanel');
        if (!target) return;
        target.innerHTML = '' +
            '<div class="os-calc-date-layout">' +
            '<div class="os-calc-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">Date Difference</span></div><div class="os-calc-date-grid"><div class="os-calc-field"><label for="osCalcDiffStart">Start Date</label><input id="osCalcDiffStart" type="date"></div><div class="os-calc-field"><label for="osCalcDiffEnd">End Date</label><input id="osCalcDiffEnd" type="date"></div></div><div class="os-calc-date-actions" style="margin-top:8px;"><button type="button" class="os-calc-action-btn" id="osCalcDiffCalcBtn">Calculate Difference</button></div><div class="os-calc-date-output" id="osCalcDiffOutput" style="margin-top:8px;"></div></div>' +
            '<div class="os-calc-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">Add or Subtract Duration</span></div><div class="os-calc-date-grid"><div class="os-calc-field"><label for="osCalcOffsetBase">Base Date</label><input id="osCalcOffsetBase" type="date"></div><div class="os-calc-field"><label for="osCalcOffsetAmount">Amount</label><input id="osCalcOffsetAmount" type="number" step="1"></div><div class="os-calc-field"><label for="osCalcOffsetUnit">Unit</label><select id="osCalcOffsetUnit"><option value="days">Days</option><option value="weeks">Weeks</option><option value="months">Months</option><option value="years">Years</option></select></div><div class="os-calc-field"><label for="osCalcHelperDate">Inspect Date</label><input id="osCalcHelperDate" type="date"></div></div><div class="os-calc-date-actions" style="margin-top:8px;"><button type="button" class="os-calc-outline-btn" id="osCalcOffsetSubtractBtn">Subtract</button><button type="button" class="os-calc-action-btn" id="osCalcOffsetAddBtn">Add</button></div><div class="os-calc-date-output" id="osCalcOffsetOutput" style="margin-top:8px;"></div></div>' +
            '<div class="os-calc-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">Calendar Helper</span></div><div class="os-calc-date-output" id="osCalcHelperOutput"></div></div>' +
            '<div class="os-calc-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">History</span></div><div class="calc-history" id="osCalcDateHistory"></div></div>' +
            '</div>';
    }

    function renderUnitsPanelFrame() {
        var target = document.getElementById('osCalcUnitsPanel');
        if (!target) return;
        target.innerHTML = '' +
            '<div class="os-calc-units-layout">' +
            '<div class="os-calc-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">Convert Units</span></div><div class="os-calc-unit-grid"><div class="os-calc-field"><label for="osCalcUnitCategory">Category</label><select id="osCalcUnitCategory"></select></div><div class="os-calc-field"><label for="osCalcUnitValue">Value</label><input id="osCalcUnitValue" type="number" step="any"></div><div class="os-calc-field"><label for="osCalcUnitFrom">From</label><select id="osCalcUnitFrom"></select></div><div class="os-calc-field"><label for="osCalcUnitTo">To</label><select id="osCalcUnitTo"></select></div></div><div class="os-calc-unit-actions" style="margin-top:8px;"><button type="button" class="os-calc-outline-btn" id="osCalcUnitSwapBtn">Swap</button><button type="button" class="os-calc-convert-btn" id="osCalcUnitConvertBtn">Convert</button></div><div class="os-calc-unit-result" id="osCalcUnitResult" style="margin-top:8px;"></div></div>' +
            '<div class="os-calc-card"><div class="os-calc-panel-header"><span class="os-calc-panel-title">History</span></div><div class="calc-history" id="osCalcUnitHistory"></div></div>' +
            '</div>';
    }

    function historyKeyForMode(mode) {
        if (mode === 'standard' || mode === 'scientific' || mode === 'programmer') return mode;
        if (mode === 'graphing') return 'graphing';
        if (mode === 'date') return 'date';
        if (mode === 'units') return 'units';
        return 'standard';
    }

    function getCurrentHistory() {
        return state[historyKeyForMode(state.activeMode)].history;
    }

    function addHistoryEntry(mode, label, result, meta) {
        var target = state[historyKeyForMode(mode)].history;
        target.unshift({ label: label, result: result, meta: meta || '', timestamp: Date.now() });
        if (target.length > MAX_HISTORY) target.length = MAX_HISTORY;
        renderHistory();
        scheduleSave();
    }

    function clearCurrentHistory() {
        state[historyKeyForMode(state.activeMode)].history = [];
        renderHistory();
        scheduleSave();
    }

    function toggleCalculatorPanel() {
        if (!panel) initializeShell();
        if (!contentRoot) return;
        var onOpen = function () {
            ensurePanelSize();
            renderAll();
            focusPrimaryField();
            if (typeof window.ensurePanelVisible === 'function') setTimeout(function () { window.ensurePanelVisible(panel); }, 10);
        };
        if (typeof window.smartTogglePanel === 'function') window.smartTogglePanel(panel, onOpen, null);
        else {
            panel.classList.toggle('open');
            if (panel.classList.contains('open')) onOpen();
        }
    }

    function ensurePanelSize() {
        if (!panel) return;
        var width = parseInt(panel.style.width, 10) || panel.offsetWidth || 0;
        var height = parseInt(panel.style.height, 10) || panel.offsetHeight || 0;
        if (!state.meta.panelMigrated || width < 700 || height < 500) {
            panel.style.width = Math.min(window.innerWidth - 24, 820) + 'px';
            panel.style.height = Math.min(window.innerHeight - 34, 520) + 'px';
            panel.style.left = '40px';
            panel.style.top = '72px';
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
            panel.style.transform = 'none';
            state.meta.panelMigrated = true;
            if (typeof window.saveWindowState === 'function') { try { window.saveWindowState('calculatorPanel'); } catch (error) {} }
            scheduleSave();
        }
    }

    function focusPrimaryField() {
        var targetId = state.activeMode === 'graphing' ? 'osCalcGraphXMin' : (state.activeMode === 'date' ? 'osCalcDiffStart' : (state.activeMode === 'units' ? 'osCalcUnitValue' : 'calcExpression'));
        var el = document.getElementById(targetId);
        if (el) el.focus();
    }

    function setActiveMode(mode) {
        if (!MODE_META[mode]) return;
        if (state.activeMode !== mode && (state.activeMode === 'standard' || state.activeMode === 'scientific' || state.activeMode === 'programmer')) syncExpressionFromField();
        state.activeMode = mode;
        renderAll();
        scheduleSave();
    }

    function onShellClick(event) {
        var modeButton = event.target.closest('[data-mode]');
        if (modeButton) { setActiveMode(modeButton.getAttribute('data-mode')); return; }
        var graphAdd = event.target.closest('[data-graph-add]');
        if (graphAdd) { addGraphRow(graphAdd.getAttribute('data-graph-add')); return; }
        var calcAction = event.target.closest('[data-calc-action]');
        if (calcAction) { handleCalcAction(calcAction.getAttribute('data-calc-action')); return; }
        var baseButton = event.target.closest('[data-prog-base]');
        if (baseButton) { state.programmer.base = baseButton.getAttribute('data-prog-base'); renderAll(); scheduleSave(); return; }
        var wordButton = event.target.closest('[data-prog-word]');
        if (wordButton) { state.programmer.wordSize = Number(wordButton.getAttribute('data-prog-word')); renderProgrammerPanel(); renderKeypad(); scheduleSave(); return; }
        var historyItem = event.target.closest('.calc-history-item[data-history-index]');
        if (historyItem && (state.activeMode === 'standard' || state.activeMode === 'scientific' || state.activeMode === 'programmer')) {
            var item = getCurrentHistory()[Number(historyItem.getAttribute('data-history-index'))];
            if (item) setExpressionValue(item.label || '');
            return;
        }
        if (event.target.id === 'osCalcGraphRenderBtn') { renderGraphCanvas(); addHistoryEntry('graphing', 'Render graph', 'Updated'); return; }
        if (event.target.id === 'osCalcGraphResetView') { state.graphing.view = { xMin: -10, xMax: 10, yMin: -10, yMax: 10 }; renderGraphInputs(); renderGraphCanvas(); scheduleSave(); return; }
        if (event.target.id === 'osCalcGraphAnalyzeBtn') { renderGraphAnalysis(); addHistoryEntry('graphing', 'Analyze graph window', 'Updated'); return; }
        if (event.target.id === 'osCalcRegressionSampleBtn') { state.graphing.dataset = DEFAULT_REGRESSION_SAMPLE; state.graphing.datasetSeeded = true; renderRegressionPanel(); scheduleSave(); return; }
        if (event.target.id === 'osCalcRegressionClearBtn') { state.graphing.dataset = ''; state.graphing.regressionResult = null; state.graphing.datasetSeeded = true; renderRegressionPanel(); renderGraphCanvas(); scheduleSave(); return; }
        if (event.target.id === 'osCalcRegressionFitBtn') { fitRegression(); return; }
        if (event.target.id === 'osCalcDiffCalcBtn') { calculateDateDifference(); return; }
        if (event.target.id === 'osCalcOffsetAddBtn') { calculateDateOffset(1); return; }
        if (event.target.id === 'osCalcOffsetSubtractBtn') { calculateDateOffset(-1); return; }
        if (event.target.id === 'osCalcUnitConvertBtn') { convertUnits(true); return; }
        if (event.target.id === 'osCalcUnitSwapBtn') { swapUnits(); return; }
        if (event.target.id === 'osCalcResetAllBtn') { resetCalculatorState(); return; }
        if (event.target.id === 'osCalcAngleToggle') { state.global.angleMode = state.global.angleMode === 'DEG' ? 'RAD' : 'DEG'; renderHeader(); if (state.activeMode === 'graphing') renderGraphCanvas(); scheduleSave(); return; }
        if (event.target.classList.contains('os-calc-graph-row-remove')) { removeGraphRow(event.target.getAttribute('data-row-id')); return; }
        var insertButton = event.target.closest('[data-insert]');
        if (insertButton) {
            var expr = document.getElementById('calcExpression');
            if (!expr) return;
            insertIntoExpression(expr, insertButton.getAttribute('data-insert'));
            syncExpressionFromField();
            scheduleSave();
        }
    }

    function handleCalcAction(action) {
        var expr = document.getElementById('calcExpression');
        if (action === 'calculate-expression') { calculateExpression(); return; }
        if (!expr) return;
        if (action === 'clear-expression') { expr.value = ''; syncExpressionFromField(); scheduleSave(); return; }
        if (action === 'backspace-expression') { backspaceExpression(expr); syncExpressionFromField(); scheduleSave(); return; }
        if (action === 'append-result') { insertIntoExpression(expr, formatResultForInsertion()); syncExpressionFromField(); scheduleSave(); return; }
        if (action === 'memory-clear') { state.global.memory = 0; renderHeader(); scheduleSave(); return; }
        if (action === 'memory-recall') { insertIntoExpression(expr, formatNumber(Number(state.global.memory || 0))); syncExpressionFromField(); scheduleSave(); return; }
        if (action === 'memory-store') { state.global.memory = readDisplayNumericValue(); renderHeader(); scheduleSave(); return; }
        if (action === 'memory-add') { state.global.memory += readDisplayNumericValue(); renderHeader(); scheduleSave(); return; }
        if (action === 'memory-subtract') { state.global.memory -= readDisplayNumericValue(); renderHeader(); scheduleSave(); return; }
    }

    function onShellInput(event) {
        if (event.target.id === 'calcExpression') { syncExpressionFromField(); scheduleSave(); return; }
        if (event.target.id === 'osCalcDatasetInput') { state.graphing.dataset = event.target.value; scheduleSave(); return; }
        if (event.target.id === 'osCalcOffsetAmount') { state.date.offsetAmount = event.target.value; scheduleSave(); return; }
        if (event.target.id === 'osCalcUnitValue') { state.units.value = event.target.value; convertUnits(false, false); return; }
        if (event.target.id === 'osCalcGraphTableStep') { state.graphing.tableStep = Number(event.target.value) || 1; renderGraphTable(); scheduleSave(); return; }
        if (event.target.getAttribute('data-graph-row-id')) {
            updateGraphRowDraft(event.target);
            return;
        }
    }

    function isShellEditableField(target) {
        return !!(target && contentRoot && contentRoot.contains(target) && /INPUT|TEXTAREA|SELECT/.test(target.tagName));
    }

    function hasFocusedEditableField() {
        return isShellEditableField(document.activeElement);
    }

    function scheduleDeferredRender() {
        if (deferredRenderTimer) clearTimeout(deferredRenderTimer);
        deferredRenderTimer = setTimeout(function () {
            deferredRenderTimer = null;
            if (hasFocusedEditableField()) {
                scheduleDeferredRender();
                return;
            }
            renderAll();
        }, 180);
    }

    function onShellFieldKeydown(event) {
        if (!panel || !panel.classList.contains('open')) return;
        if ((state.activeMode === 'standard' || state.activeMode === 'scientific' || state.activeMode === 'programmer') && event.key === 'Enter' && !event.shiftKey && event.target && event.target.id === 'calcExpression') {
            event.preventDefault();
            event.stopPropagation();
            calculateExpression();
        }
    }

    function onShellFieldFocusChange(event) {
        updateSelectionDebugState(event.target, 'focusin');
    }

    function onShellFieldSelectionChange(event) {
        updateSelectionDebugState(event.target, event.type);
    }

    function updateSelectionDebugState(target, stage) {
        if (!target || !contentRoot || !contentRoot.contains(target)) return;
        if (!/INPUT|TEXTAREA/.test(target.tagName)) return;
        window.osCalcSelectionDebug = {
            stage: stage || '',
            activeMode: state.activeMode,
            id: target.id || '',
            tag: target.tagName,
            valueLength: String(target.value || '').length,
            selectionStart: Number.isInteger(target.selectionStart) ? target.selectionStart : null,
            selectionEnd: Number.isInteger(target.selectionEnd) ? target.selectionEnd : null,
            focusedId: document.activeElement && document.activeElement.id ? document.activeElement.id : '',
            focusedTag: document.activeElement && document.activeElement.tagName ? document.activeElement.tagName : ''
        };
    }

    function onShellChange(event) {
        if (event.target.id === 'osCalcProgrammerSigned') { state.programmer.signed = !!event.target.checked; renderProgrammerPanel(); scheduleSave(); return; }
        if (event.target.id === 'osCalcGraphXMin' || event.target.id === 'osCalcGraphXMax' || event.target.id === 'osCalcGraphYMin' || event.target.id === 'osCalcGraphYMax') { syncGraphViewFromInputs(); renderGraphCanvas(); scheduleSave(); return; }
        if (event.target.id === 'osCalcGraphTableRow') { state.graphing.selectedRowId = event.target.value; renderGraphTable(); scheduleSave(); return; }
        if (event.target.id === 'osCalcRegressionType') { state.graphing.regressionType = event.target.value; scheduleSave(); return; }
        if (event.target.id === 'osCalcDiffStart') { state.date.diffStart = event.target.value; scheduleSave(); return; }
        if (event.target.id === 'osCalcDiffEnd') { state.date.diffEnd = event.target.value; scheduleSave(); return; }
        if (event.target.id === 'osCalcOffsetBase') { state.date.offsetBase = event.target.value; renderDateHelper(); scheduleSave(); return; }
        if (event.target.id === 'osCalcOffsetUnit') { state.date.offsetUnit = event.target.value; scheduleSave(); return; }
        if (event.target.id === 'osCalcHelperDate') { state.date.helperDate = event.target.value; renderDateHelper(); scheduleSave(); return; }
        if (event.target.id === 'osCalcUnitCategory') { state.units.category = event.target.value; syncUnitSelections(state.units); renderUnitSelects(); convertUnits(false, false); scheduleSave(); return; }
        if (event.target.id === 'osCalcUnitFrom') { state.units.fromUnit = event.target.value; convertUnits(false, false); scheduleSave(); return; }
        if (event.target.id === 'osCalcUnitTo') { state.units.toUnit = event.target.value; convertUnits(false, false); scheduleSave(); return; }
        if (event.target.getAttribute('data-graph-row-id')) { updateGraphRowField(event.target); return; }
    }

    function onGlobalKeydown(event) {
        if (!panel || !panel.classList.contains('open')) return;
        if ((state.activeMode === 'standard' || state.activeMode === 'scientific' || state.activeMode === 'programmer') && event.key === 'Enter' && !event.shiftKey && event.target && event.target.id === 'calcExpression') { event.preventDefault(); calculateExpression(); return; }
        if (event.target && /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
        if (!(state.activeMode === 'standard' || state.activeMode === 'scientific' || state.activeMode === 'programmer')) return;
        var expr = document.getElementById('calcExpression');
        if (!expr) return;
        if (event.key === 'Enter' || event.key === '=') { event.preventDefault(); calculateExpression(); return; }
        if (event.key === 'Backspace') { event.preventDefault(); backspaceExpression(expr); syncExpressionFromField(); scheduleSave(); return; }
        if (event.key.length === 1 && /[0-9A-Za-z+\-*/%^().,<>|&~ ]/.test(event.key)) {
            if (state.activeMode !== 'programmer' || validProgrammerKeyInput(event.key)) {
                event.preventDefault(); insertIntoExpression(expr, event.key); syncExpressionFromField(); scheduleSave();
            }
        }
    }

    function renderAll() {
        if (!contentRoot) return;
        renderGeneralPanel();
        renderGraphPanelFrame();
        renderDatePanelFrame();
        renderUnitsPanelFrame();
        bindGraphCanvasEvents();
        renderHeader();
        renderModePanels();
        setExpressionForActiveMode();
        renderKeypad();
        renderHistory();
        renderProgrammerPanel();
        renderGraphRows();
        renderGraphInputs();
        renderGraphAnalysis();
        renderGraphTableControls();
        renderGraphTable();
        renderRegressionPanel();
        renderDatePanel();
        renderUnitsPanel();
        if (state.activeMode === 'graphing') renderGraphCanvas();
    }

    function renderHeader() {
        setText('osCalcModeTitle', MODE_META[state.activeMode].name);
        setText('osCalcModeDescription', MODE_META[state.activeMode].description);
        setText('osCalcAnsRail', state.activeMode === 'programmer' ? (state.programmer.lastResult || '0') : formatNumber(Number(state.global.ans || 0)));
        setText('osCalcMemoryRail', formatNumber(Number(state.global.memory || 0)));
        setText('osCalcAngleRail', state.global.angleMode);
        setText('osCalcAnsMeta', 'Ans: ' + (state.activeMode === 'programmer' ? (state.programmer.lastResult || '0') : formatNumber(Number(state.global.ans || 0))));
        setText('osCalcMemoryMeta', 'Memory: ' + formatNumber(Number(state.global.memory || 0)));
        setText('osCalcGeneralModeMeta', state.activeMode === 'programmer' ? (state.programmer.base + ' · ' + state.programmer.wordSize + '-bit ' + (state.programmer.signed ? 'signed' : 'unsigned')) : (state.activeMode === 'scientific' ? ('Angle: ' + state.global.angleMode) : 'Ready'));
        contentRoot.querySelectorAll('[data-mode]').forEach(function (button) { button.classList.toggle('active', button.getAttribute('data-mode') === state.activeMode); });
        var angleToggle = document.getElementById('osCalcAngleToggle');
        if (angleToggle) {
            angleToggle.textContent = state.global.angleMode;
            angleToggle.style.visibility = (state.activeMode === 'scientific' || state.activeMode === 'graphing') ? 'visible' : 'hidden';
            angleToggle.classList.toggle('active', state.activeMode === 'scientific' || state.activeMode === 'graphing');
        }
    }

    function renderModePanels() {
        toggleHidden('osCalcGeneralPanel', !(state.activeMode === 'standard' || state.activeMode === 'scientific' || state.activeMode === 'programmer'));
        toggleHidden('osCalcGraphPanel', state.activeMode !== 'graphing');
        toggleHidden('osCalcDatePanel', state.activeMode !== 'date');
        toggleHidden('osCalcUnitsPanel', state.activeMode !== 'units');
    }

    function renderKeypad() {
        var keypad = document.getElementById('osCalcKeypad');
        var label = document.getElementById('osCalcKeypadLabel');
        if (!keypad || !label) return;
        var groups = state.activeMode === 'scientific' ? STANDARD_KEYPAD.concat(SCIENTIFIC_KEYPAD) : (state.activeMode === 'programmer' ? PROGRAMMER_KEYPAD : STANDARD_KEYPAD);
        label.textContent = state.activeMode === 'scientific' ? 'Scientific entry' : (state.activeMode === 'programmer' ? 'Programmer entry' : 'Standard entry');
        keypad.innerHTML = groups.flat().map(function (button) {
            var disabled = state.activeMode === 'programmer' && button.insert && /^[A-F]$/.test(button.insert) && !isDigitAvailableInBase(button.insert, state.programmer.base);
            return '<button type="button" class="os-calc-key ' + escapeHtml(button.className || '') + '" ' + (button.insert ? 'data-insert="' + escapeHtml(button.insert) + '" ' : '') + (button.action ? 'data-calc-action="' + escapeHtml(button.action) + '" ' : '') + (disabled ? 'disabled ' : '') + '>' + escapeHtml(button.label) + '</button>';
        }).join('');
    }

    function setExpressionForActiveMode() {
        var expr = document.getElementById('calcExpression');
        if (!expr) return;
        if (state.activeMode === 'standard') { expr.value = state.standard.expression || ''; expr.placeholder = 'Example: (12 + 3) * 4'; }
        else if (state.activeMode === 'scientific') { expr.value = state.scientific.expression || ''; expr.placeholder = 'Example: sin(pi / 4) ^ 2 + log(100)'; }
        else if (state.activeMode === 'programmer') { expr.value = state.programmer.expression || ''; expr.placeholder = 'Example: A0 AND FF, 1 << 5, NOT 0'; }
    }

    function syncExpressionFromField() {
        var expr = document.getElementById('calcExpression');
        if (!expr) return;
        if (state.activeMode === 'standard') state.standard.expression = expr.value;
        else if (state.activeMode === 'scientific') state.scientific.expression = expr.value;
        else if (state.activeMode === 'programmer') state.programmer.expression = expr.value;
    }

    function setExpressionValue(value) {
        var expr = document.getElementById('calcExpression');
        if (!expr) return;
        expr.value = value || '';
        syncExpressionFromField();
    }

    function formatResultForInsertion() {
        return state.activeMode === 'programmer' ? (state.programmer.lastResult || '0') : formatNumber(Number(state.global.ans || 0));
    }

    function readDisplayNumericValue() {
        if (state.activeMode === 'programmer') return Number(bigIntToSignedOrUnsigned(parseProgrammerLastResult(), state.programmer.signed));
        return Number(state.global.ans || 0);
    }

    function parseProgrammerLastResult() {
        try { return BigInt(state.programmer.lastResult || '0'); } catch (error) { return 0n; }
    }

    function renderHistory() {
        if (state.activeMode === 'date') { renderNamedHistory('osCalcDateHistory', state.date.history); return; }
        if (state.activeMode === 'units') { renderNamedHistory('osCalcUnitHistory', state.units.history); return; }
        var historyDiv = document.getElementById('calcHistory');
        if (!historyDiv) return;
        var history = getCurrentHistory();
        historyDiv.innerHTML = !history.length ? '<div class="os-calc-history-placeholder os-calc-empty">No history yet for this mode.</div>' : history.map(function (item, index) {
            return '<div class="calc-history-item" data-history-index="' + index + '"><div class="calc-history-expr">' + escapeHtml(item.label) + '</div><div class="calc-history-result">' + escapeHtml(item.result) + '</div><div class="os-calc-history-meta">' + escapeHtml(item.meta || formatTimestamp(item.timestamp)) + '</div></div>';
        }).join('');
    }

    function renderNamedHistory(elementId, history) {
        var target = document.getElementById(elementId);
        if (!target) return;
        target.innerHTML = !history.length ? '<div class="os-calc-history-placeholder os-calc-empty">No history yet.</div>' : history.map(function (item) {
            return '<div class="calc-history-item"><div class="calc-history-expr">' + escapeHtml(item.label) + '</div><div class="calc-history-result">' + escapeHtml(item.result) + '</div><div class="os-calc-history-meta">' + escapeHtml(item.meta || formatTimestamp(item.timestamp)) + '</div></div>';
        }).join('');
    }

    function renderProgrammerPanel() {
        toggleHidden('osCalcProgrammerCard', state.activeMode !== 'programmer');
        if (state.activeMode !== 'programmer') return;
        var result = normalizeProgrammerResult(parseProgrammerLastResult());
        var baseControls = document.getElementById('osCalcProgrammerBaseControls');
        var wordControls = document.getElementById('osCalcProgrammerWordControls');
        if (baseControls) baseControls.querySelectorAll('button').forEach(function (button) { button.classList.toggle('active', button.getAttribute('data-prog-base') === state.programmer.base); });
        if (wordControls) wordControls.querySelectorAll('button').forEach(function (button) { button.classList.toggle('active', Number(button.getAttribute('data-prog-word')) === state.programmer.wordSize); });
        var signed = document.getElementById('osCalcProgrammerSigned');
        if (signed) signed.checked = !!state.programmer.signed;
        setHtml('osCalcProgrammerValues', programmerValueBlock('DEC', formatProgrammerDecimal(result)) + programmerValueBlock('HEX', formatProgrammerBase(result, 16)) + programmerValueBlock('OCT', formatProgrammerBase(result, 8)) + programmerValueBlock('BIN', formatProgrammerBase(result, 2)));
        setHtml('osCalcBitGrid', buildBitGrid(result, state.programmer.wordSize));
    }

    function updateGraphRowField(target) {
        var row = findGraphRow(target.getAttribute('data-graph-row-id'));
        var field = target.getAttribute('data-graph-field');
        if (!row || !field) return;
        if (field === 'enabled') row.enabled = !!target.checked;
        else row[field] = target.value;
        if (field === 'type') {
            if (row.type !== 'parametric') row.exprB = '';
            if (row.type === 'parametric' && !row.exprB) row.exprB = 'sin(t)';
        }
        state.graphing.selectedRowId = row.id;
        if (field === 'type' || field === 'enabled') {
            renderGraphRows();
            renderGraphTableControls();
            renderGraphTable();
        } else if (field === 'exprA' || field === 'exprB') {
            renderGraphTable();
        }
        renderGraphCanvas();
        scheduleSave();
    }

    function updateGraphRowDraft(target) {
        var row = findGraphRow(target.getAttribute('data-graph-row-id'));
        var field = target.getAttribute('data-graph-field');
        if (!row || !field) return;
        if (field === 'enabled') row.enabled = !!target.checked;
        else row[field] = target.value;
        state.graphing.selectedRowId = row.id;
        if (field === 'color' || field === 'enabled') renderGraphCanvas();
        scheduleSave();
    }

    function addGraphRow(type) {
        var row = createDefaultGraphRow(state.graphing.rows.length + 1, type || 'cartesian');
        state.graphing.rows.push(row);
        state.graphing.selectedRowId = row.id;
        renderGraphRows();
        renderGraphTableControls();
        renderGraphCanvas();
        scheduleSave();
    }

    function removeGraphRow(id) {
        if (state.graphing.rows.length <= 1) return;
        state.graphing.rows = state.graphing.rows.filter(function (row) { return row.id !== id; });
        if (!findGraphRow(state.graphing.selectedRowId) && state.graphing.rows[0]) state.graphing.selectedRowId = state.graphing.rows[0].id;
        renderGraphRows();
        renderGraphTableControls();
        renderGraphCanvas();
        scheduleSave();
    }

    function findGraphRow(id) {
        return state.graphing.rows.find(function (row) { return row.id === id; });
    }

    function renderGraphRows() {
        var rowsEl = document.getElementById('osCalcGraphRows');
        if (!rowsEl) return;
        rowsEl.innerHTML = state.graphing.rows.map(function (row) {
            return '<div class="os-calc-graph-row"><label class="os-calc-checkbox"><input type="checkbox" data-graph-row-id="' + escapeHtml(row.id) + '" data-graph-field="enabled" ' + (row.enabled ? 'checked' : '') + '> ' + escapeHtml(row.label) + '</label><select data-graph-row-id="' + escapeHtml(row.id) + '" data-graph-field="type"><option value="cartesian" ' + (row.type === 'cartesian' ? 'selected' : '') + '>Cartesian</option><option value="parametric" ' + (row.type === 'parametric' ? 'selected' : '') + '>Parametric</option><option value="polar" ' + (row.type === 'polar' ? 'selected' : '') + '>Polar</option></select><input type="text" placeholder="' + escapeHtml(row.type === 'parametric' ? 'x(t)' : (row.type === 'polar' ? 'r(theta)' : 'y(x)')) + '" value="' + escapeHtml(row.exprA || '') + '" data-graph-row-id="' + escapeHtml(row.id) + '" data-graph-field="exprA"><input type="text" placeholder="' + escapeHtml(row.type === 'parametric' ? 'y(t)' : 'Optional') + '" value="' + escapeHtml(row.exprB || '') + '" data-graph-row-id="' + escapeHtml(row.id) + '" data-graph-field="exprB" ' + (row.type === 'parametric' ? '' : 'disabled') + '><input type="color" value="' + escapeHtml(row.color || GRAPH_COLORS[0]) + '" data-graph-row-id="' + escapeHtml(row.id) + '" data-graph-field="color"><button type="button" class="os-calc-graph-row-remove" data-row-id="' + escapeHtml(row.id) + '">×</button></div>';
        }).join('');
    }

    function renderGraphInputs() {
        setInputValue('osCalcGraphXMin', state.graphing.view.xMin);
        setInputValue('osCalcGraphXMax', state.graphing.view.xMax);
        setInputValue('osCalcGraphYMin', state.graphing.view.yMin);
        setInputValue('osCalcGraphYMax', state.graphing.view.yMax);
        setInputValue('osCalcGraphTableStep', state.graphing.tableStep);
    }

    function syncGraphViewFromInputs() {
        var xMin = Number(document.getElementById('osCalcGraphXMin').value);
        var xMax = Number(document.getElementById('osCalcGraphXMax').value);
        var yMin = Number(document.getElementById('osCalcGraphYMin').value);
        var yMax = Number(document.getElementById('osCalcGraphYMax').value);
        if (!isFinite(xMin) || !isFinite(xMax) || !isFinite(yMin) || !isFinite(yMax)) return;
        if (xMin === xMax || yMin === yMax) return;
        state.graphing.view = { xMin: Math.min(xMin, xMax), xMax: Math.max(xMin, xMax), yMin: Math.min(yMin, yMax), yMax: Math.max(yMin, yMax) };
    }

    function renderGraphTrace() {
        if (graphTraceEl) graphTraceEl.textContent = state.graphing.traceMessage || 'Trace idle';
    }

    function worldToCanvasX(x, width) { var view = state.graphing.view; return ((x - view.xMin) / (view.xMax - view.xMin)) * width; }
    function worldToCanvasY(y, height) { var view = state.graphing.view; return height - (((y - view.yMin) / (view.yMax - view.yMin)) * height); }
    function canvasToWorld(px, py, width, height) { var view = state.graphing.view; return { x: view.xMin + ((px / width) * (view.xMax - view.xMin)), y: view.yMax - ((py / height) * (view.yMax - view.yMin)) }; }
    function lerp(a, b, t) { return a + ((b - a) * t); }

    function renderGraphCanvas() {
        if (!graphCanvas || state.activeMode !== 'graphing') { renderGraphTrace(); return; }
        var ctx = graphCanvas.getContext('2d');
        var rect = graphCanvas.getBoundingClientRect();
        if (!ctx || !rect.width || !rect.height) return;
        var ratio = window.VellumPiWindowPolicy && typeof window.VellumPiWindowPolicy.clampDevicePixelRatio === 'function'
            ? window.VellumPiWindowPolicy.clampDevicePixelRatio(window.devicePixelRatio)
            : (window.devicePixelRatio || 1);
        graphCanvas.width = Math.round(rect.width * ratio);
        graphCanvas.height = Math.round(rect.height * ratio);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, rect.width, rect.height);
        var gradient = ctx.createLinearGradient(0, 0, 0, rect.height);
        gradient.addColorStop(0, '#07111f');
        gradient.addColorStop(1, '#020617');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, rect.width, rect.height);
        drawGraphGrid(ctx, rect.width, rect.height);
        compileActiveGraphRows().forEach(function (entry) { drawCompiledGraph(ctx, rect.width, rect.height, entry); });
        drawDatasetOverlay(ctx, rect.width, rect.height);
        renderGraphTrace();
    }

    function drawGraphGrid(ctx, width, height) {
        var view = state.graphing.view;
        var xStep = niceStep((view.xMax - view.xMin) / 10);
        var yStep = niceStep((view.yMax - view.yMin) / 8);
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(148,163,184,0.12)';
        for (var x = Math.ceil(view.xMin / xStep) * xStep; x <= view.xMax; x += xStep) { var px = worldToCanvasX(x, width); ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, height); ctx.stroke(); }
        for (var y = Math.ceil(view.yMin / yStep) * yStep; y <= view.yMax; y += yStep) { var py = worldToCanvasY(y, height); ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(width, py); ctx.stroke(); }
        ctx.strokeStyle = 'rgba(248,250,252,0.35)';
        var zeroX = worldToCanvasX(0, width);
        var zeroY = worldToCanvasY(0, height);
        if (zeroX >= 0 && zeroX <= width) { ctx.beginPath(); ctx.moveTo(zeroX, 0); ctx.lineTo(zeroX, height); ctx.stroke(); }
        if (zeroY >= 0 && zeroY <= height) { ctx.beginPath(); ctx.moveTo(0, zeroY); ctx.lineTo(width, zeroY); ctx.stroke(); }
    }

    function niceStep(raw) {
        var exponent = Math.floor(Math.log10(Math.abs(raw || 1)));
        var fraction = (raw || 1) / Math.pow(10, exponent);
        var base = fraction <= 1 ? 1 : (fraction <= 2 ? 2 : (fraction <= 5 ? 5 : 10));
        return base * Math.pow(10, exponent);
    }

    function compileActiveGraphRows() {
        return state.graphing.rows.filter(function (row) { return row.enabled && String(row.exprA || '').trim(); }).map(function (row) {
            try {
                if (row.type === 'parametric') return { row: row, type: 'parametric', astA: parseScientificExpression(row.exprA), astB: parseScientificExpression(row.exprB || '0') };
                if (row.type === 'polar') return { row: row, type: 'polar', astA: parseScientificExpression(row.exprA) };
                return { row: row, type: 'cartesian', astA: parseScientificExpression(row.exprA) };
            } catch (error) {
                return { row: row, type: row.type, error: error.message };
            }
        });
    }

    function drawCompiledGraph(ctx, width, height, entry) {
        if (entry.error) return;
        ctx.strokeStyle = entry.row.color || GRAPH_COLORS[0];
        ctx.lineWidth = 2;
        ctx.beginPath();
        var view = state.graphing.view;
        var steps = 420;
        var started = false;
        for (var i = 0; i <= steps; i++) {
            var sample = lerp(view.xMin, view.xMax, i / steps);
            var point;
            try { point = graphRowPoint(entry, sample); } catch (error) { started = false; continue; }
            if (!isFinite(point.x) || !isFinite(point.y)) { started = false; continue; }
            var px = worldToCanvasX(point.x, width);
            var py = worldToCanvasY(point.y, height);
            if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
        }
        ctx.stroke();
    }

    function graphRowPoint(entry, input) {
        if (entry.type === 'parametric') return { input: input, x: evaluateMathAst(entry.astA, { x: input, t: input, theta: input, Ans: state.global.ans }), y: evaluateMathAst(entry.astB, { x: input, t: input, theta: input, Ans: state.global.ans }) };
        if (entry.type === 'polar') { var r = evaluateMathAst(entry.astA, { x: input, t: input, theta: input, Ans: state.global.ans }); return { input: input, x: r * Math.cos(input), y: r * Math.sin(input) }; }
        return { input: input, x: input, y: evaluateMathAst(entry.astA, { x: input, t: input, theta: input, Ans: state.global.ans }) };
    }

    function renderGraphAnalysis() {
        var target = document.getElementById('osCalcGraphAnalysis');
        if (!target) return;
        var compiled = compileActiveGraphRows();
        var parts = [];
        compiled.filter(function (entry) { return entry.type === 'cartesian' && !entry.error; }).forEach(function (entry) {
            var roots = findRootsForCartesian(entry.astA);
            var extrema = findExtremaForCartesian(entry.astA);
            parts.push('<div><strong>' + escapeHtml(entry.row.label) + '</strong></div>');
            parts.push('<div>Roots: ' + escapeHtml(roots.length ? roots.map(formatPoint).join(', ') : 'none') + '</div>');
            parts.push('<div>Extrema: ' + escapeHtml(extrema.length ? extrema.map(formatPoint).join(', ') : 'none') + '</div><div>&nbsp;</div>');
        });
        var cartesian = compiled.filter(function (entry) { return entry.type === 'cartesian' && !entry.error; });
        if (cartesian.length >= 2) parts.push('<div>Intersections ' + escapeHtml(cartesian[0].row.label + ' / ' + cartesian[1].row.label) + ': ' + escapeHtml(findIntersections(cartesian[0].astA, cartesian[1].astA).map(formatPoint).join(', ') || 'none') + '</div>');
        target.innerHTML = parts.length ? parts.join('') : '<div class="os-calc-empty">Add valid Cartesian functions to see roots, extrema, and intersections.</div>';
    }

    function safeEvalGraphAst(ast, x) { try { return evaluateMathAst(ast, { x: x, t: x, theta: x, Ans: state.global.ans }); } catch (error) { return NaN; } }
    function formatPoint(point) { return '(' + formatNumber(point.x) + ', ' + formatNumber(point.y) + ')'; }

    function findRootsForCartesian(ast) {
        var view = state.graphing.view; var roots = []; var steps = 240; var prevX = view.xMin; var prevY = safeEvalGraphAst(ast, prevX);
        for (var i = 1; i <= steps; i++) {
            var x = lerp(view.xMin, view.xMax, i / steps); var y = safeEvalGraphAst(ast, x);
            if (isFinite(prevY) && isFinite(y)) {
                if (Math.abs(y) < 1e-6) roots.push({ x: x, y: y });
                else if (prevY === 0 || (prevY < 0 && y > 0) || (prevY > 0 && y < 0)) { var root = bisectRoot(ast, prevX, x); if (isFinite(root)) roots.push({ x: root, y: safeEvalGraphAst(ast, root) }); }
            }
            prevX = x; prevY = y;
        }
        return dedupePoints(roots, 0.05).slice(0, 8);
    }

    function findExtremaForCartesian(ast) {
        var view = state.graphing.view; var points = []; var result = []; var steps = 260;
        for (var i = 0; i <= steps; i++) { var x = lerp(view.xMin, view.xMax, i / steps); var y = safeEvalGraphAst(ast, x); if (isFinite(y)) points.push({ x: x, y: y }); }
        for (var j = 1; j < points.length - 1; j++) { var p = points[j - 1], c = points[j], n = points[j + 1]; if ((c.y <= p.y && c.y <= n.y) || (c.y >= p.y && c.y >= n.y)) result.push(c); }
        return dedupePoints(result, 0.2).slice(0, 8);
    }

    function findIntersections(astA, astB) { return findRootsForCartesian({ type: 'binary', op: '-', left: astA, right: astB }).map(function (point) { return { x: point.x, y: safeEvalGraphAst(astA, point.x) }; }); }
    function dedupePoints(points, epsilon) { var out = []; points.forEach(function (point) { if (!out.some(function (existing) { return Math.abs(existing.x - point.x) < epsilon; })) out.push(point); }); return out; }
    function bisectRoot(ast, left, right) { var a = left, b = right, fa = safeEvalGraphAst(ast, a), fb = safeEvalGraphAst(ast, b); if (!isFinite(fa) || !isFinite(fb)) return NaN; for (var i = 0; i < 32; i++) { var mid = (a + b) / 2, fm = safeEvalGraphAst(ast, mid); if (!isFinite(fm) || Math.abs(fm) < 1e-8) return mid; if ((fa < 0 && fm > 0) || (fa > 0 && fm < 0)) { b = mid; fb = fm; } else { a = mid; fa = fm; } } return (a + b) / 2; }

    function renderGraphTableControls() {
        var select = document.getElementById('osCalcGraphTableRow'); if (!select) return;
        var enabledRows = state.graphing.rows.filter(function (row) { return row.enabled; });
        if (!findGraphRow(state.graphing.selectedRowId) && enabledRows[0]) state.graphing.selectedRowId = enabledRows[0].id;
        select.innerHTML = enabledRows.map(function (row) { return '<option value="' + escapeHtml(row.id) + '" ' + (row.id === state.graphing.selectedRowId ? 'selected' : '') + '>' + escapeHtml(row.label + ' · ' + row.type) + '</option>'; }).join('');
    }

    function renderGraphTable() {
        var wrap = document.getElementById('osCalcGraphTableWrap'); if (!wrap) return;
        var row = findGraphRow(state.graphing.selectedRowId); if (!row || !row.enabled || !String(row.exprA || '').trim()) { wrap.innerHTML = '<div class="os-calc-empty" style="padding:12px;">Select an enabled function to build a table.</div>'; return; }
        var compiled = compileActiveGraphRows().find(function (entry) { return entry.row.id === row.id && !entry.error; }); if (!compiled) { wrap.innerHTML = '<div class="os-calc-empty" style="padding:12px;">Function contains a parse error.</div>'; return; }
        var step = Number(state.graphing.tableStep) || 1; if (!isFinite(step) || step <= 0) step = 1;
        var rows = []; var start = state.graphing.view.xMin; var end = state.graphing.view.xMax; var count = 0;
        for (var x = start; x <= end && count < 60; x += step, count++) { try { rows.push(graphRowPoint(compiled, x)); } catch (error) {} }
        wrap.innerHTML = !rows.length ? '<div class="os-calc-empty" style="padding:12px;">No finite samples in the current window.</div>' : '<table class="os-calc-table"><thead><tr><th>Input</th><th>x</th><th>y</th></tr></thead><tbody>' + rows.map(function (entry) { return '<tr><td>' + escapeHtml(formatNumber(entry.input)) + '</td><td>' + escapeHtml(formatNumber(entry.x)) + '</td><td>' + escapeHtml(formatNumber(entry.y)) + '</td></tr>'; }).join('') + '</tbody></table>';
    }

    function parseDataset(text) {
        var points = [];
        String(text || '').split(/\r?\n/).forEach(function (line) { var trimmed = line.trim(); if (!trimmed) return; var parts = trimmed.split(/[;,\s]+/).filter(Boolean); var x = Number(parts[0]); var y = Number(parts[1]); if (isFinite(x) && isFinite(y)) points.push({ x: x, y: y }); });
        return points;
    }

    function drawDatasetOverlay(ctx, width, height) {
        var points = parseDataset(state.graphing.dataset);
        if (!points.length) return;
        ctx.fillStyle = 'rgba(248,250,252,0.9)';
        points.forEach(function (point) { ctx.beginPath(); ctx.arc(worldToCanvasX(point.x, width), worldToCanvasY(point.y, height), 3.2, 0, Math.PI * 2); ctx.fill(); });
        if (!state.graphing.regressionResult) return;
        ctx.setLineDash([8, 5]); ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2; ctx.beginPath();
        var started = false;
        for (var i = 0; i <= 240; i++) {
            var x = lerp(state.graphing.view.xMin, state.graphing.view.xMax, i / 240); var y = evaluateRegressionAt(state.graphing.regressionResult, x); if (!isFinite(y)) { started = false; continue; }
            var px = worldToCanvasX(x, width), py = worldToCanvasY(y, height);
            if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
        }
        ctx.stroke(); ctx.setLineDash([]);
    }

    function fitRegression() {
        var points = parseDataset(state.graphing.dataset); var type = state.graphing.regressionType; var result = null;
        if (points.length >= 2) {
            if (type === 'linear') result = fitLinear(points);
            else if (type === 'quadratic') result = fitQuadratic(points);
            else if (type === 'exponential') result = fitExponential(points);
            else if (type === 'logarithmic') result = fitLogarithmic(points);
            else if (type === 'power') result = fitPower(points);
        }
        state.graphing.regressionResult = result;
        renderRegressionPanel();
        renderGraphCanvas();
        addHistoryEntry('graphing', 'Regression ' + type, result ? result.equation : 'No fit');
        scheduleSave();
    }

    function linearRegression(points) {
        var n = points.length, sumX = 0, sumY = 0, sumXX = 0, sumXY = 0;
        points.forEach(function (p) { sumX += p.x; sumY += p.y; sumXX += p.x * p.x; sumXY += p.x * p.y; });
        var denom = (n * sumXX) - (sumX * sumX); if (Math.abs(denom) < 1e-12) return null;
        var slope = ((n * sumXY) - (sumX * sumY)) / denom; var intercept = (sumY - slope * sumX) / n;
        return { slope: slope, intercept: intercept };
    }

    function solveLinearSystem(matrix, vector) { var n = vector.length; var a = matrix.map(function (row, index) { return row.slice().concat(vector[index]); }); for (var i = 0; i < n; i++) { var maxRow = i; for (var r = i + 1; r < n; r++) if (Math.abs(a[r][i]) > Math.abs(a[maxRow][i])) maxRow = r; var tmp = a[i]; a[i] = a[maxRow]; a[maxRow] = tmp; if (Math.abs(a[i][i]) < 1e-12) return null; var pivot = a[i][i]; for (var c = i; c <= n; c++) a[i][c] /= pivot; for (var rr = 0; rr < n; rr++) if (rr !== i) { var factor = a[rr][i]; for (var cc = i; cc <= n; cc++) a[rr][cc] -= factor * a[i][cc]; } } return a.map(function (row) { return row[n]; }); }
    function fitLinear(points) { var res = linearRegression(points); return res ? { type: 'linear', label: 'Linear fit', samples: points.length, a: res.slope, b: res.intercept, equation: 'y = ' + formatNumber(res.slope) + 'x + ' + formatNumber(res.intercept) } : null; }
    function fitQuadratic(points) { var m = [[0,0,0],[0,0,0],[0,0,0]], v = [0,0,0]; points.forEach(function (p) { var b = [p.x*p.x, p.x, 1]; for (var r=0;r<3;r++){ for (var c=0;c<3;c++) m[r][c]+=b[r]*b[c]; v[r]+=b[r]*p.y; } }); var s = solveLinearSystem(m, v); return s ? { type:'quadratic', label:'Quadratic fit', samples:points.length, a:s[0], b:s[1], c:s[2], equation:'y = ' + formatNumber(s[0]) + 'x^2 + ' + formatNumber(s[1]) + 'x + ' + formatNumber(s[2]) } : null; }
    function fitExponential(points) { var filtered = points.filter(function (p) { return p.y > 0; }).map(function (p) { return { x: p.x, y: Math.log(p.y) }; }); var r = linearRegression(filtered); return r ? { type:'exponential', label:'Exponential fit', samples:filtered.length, a:Math.exp(r.intercept), b:r.slope, equation:'y = ' + formatNumber(Math.exp(r.intercept)) + 'e^(' + formatNumber(r.slope) + 'x)' } : null; }
    function fitLogarithmic(points) { var filtered = points.filter(function (p) { return p.x > 0; }).map(function (p) { return { x: Math.log(p.x), y: p.y }; }); var r = linearRegression(filtered); return r ? { type:'logarithmic', label:'Logarithmic fit', samples:filtered.length, a:r.intercept, b:r.slope, equation:'y = ' + formatNumber(r.intercept) + ' + ' + formatNumber(r.slope) + 'ln(x)' } : null; }
    function fitPower(points) { var filtered = points.filter(function (p) { return p.x > 0 && p.y > 0; }).map(function (p) { return { x: Math.log(p.x), y: Math.log(p.y) }; }); var r = linearRegression(filtered); return r ? { type:'power', label:'Power fit', samples:filtered.length, a:Math.exp(r.intercept), b:r.slope, equation:'y = ' + formatNumber(Math.exp(r.intercept)) + 'x^' + formatNumber(r.slope) } : null; }
    function evaluateRegressionAt(result, x) { if (!result) return NaN; if (result.type === 'linear') return (result.a * x) + result.b; if (result.type === 'quadratic') return (result.a * x * x) + (result.b * x) + result.c; if (result.type === 'exponential') return result.a * Math.exp(result.b * x); if (result.type === 'logarithmic') return x > 0 ? result.a + (result.b * Math.log(x)) : NaN; if (result.type === 'power') return x > 0 ? result.a * Math.pow(x, result.b) : NaN; return NaN; }

    function renderRegressionPanel() {
        if (!state.graphing.dataset && !state.graphing.datasetSeeded) {
            state.graphing.dataset = DEFAULT_REGRESSION_SAMPLE;
            state.graphing.datasetSeeded = true;
        }
        setInputValue('osCalcDatasetInput', state.graphing.dataset || '');
        var select = document.getElementById('osCalcRegressionType'); if (select) select.value = state.graphing.regressionType || 'linear';
        var summary = document.getElementById('osCalcRegressionSummary'); if (!summary) return;
        summary.innerHTML = !state.graphing.regressionResult ? '<div class="os-calc-empty">No regression fit yet.</div>' : '<div><strong>' + escapeHtml(state.graphing.regressionResult.label) + '</strong></div><div>' + escapeHtml(state.graphing.regressionResult.equation) + '</div><div>Samples: ' + escapeHtml(String(state.graphing.regressionResult.samples)) + '</div>';
    }

    function parseIsoDate(value) { if (!value) return null; var parts = String(value).split('-').map(Number); if (parts.length !== 3 || parts.some(function (n) { return !isFinite(n); })) return null; return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])); }
    function formatIsoDate(date) { return date.toISOString().slice(0, 10); }
    function weekdayName(date) { return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][date.getUTCDay()]; }
    function dayOfYear(date) { return Math.floor((date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86400000) + 1; }
    function isoWeekNumber(date) { var temp = new Date(date.getTime()); temp.setUTCHours(0,0,0,0); temp.setUTCDate(temp.getUTCDate() + 4 - (temp.getUTCDay() || 7)); var start = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1)); return Math.ceil((((temp - start) / 86400000) + 1) / 7); }
    function isLeapYear(year) { return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0; }
    function addDuration(date, amount, unit) { var next = new Date(date.getTime()); if (unit === 'days') next.setUTCDate(next.getUTCDate() + amount); else if (unit === 'weeks') next.setUTCDate(next.getUTCDate() + amount * 7); else if (unit === 'months') next.setUTCMonth(next.getUTCMonth() + amount); else if (unit === 'years') next.setUTCFullYear(next.getUTCFullYear() + amount); return next; }
    function calendarSpan(start, end) { var reverse = end < start; var from = reverse ? end : start; var to = reverse ? start : end; var years = to.getUTCFullYear() - from.getUTCFullYear(); var months = to.getUTCMonth() - from.getUTCMonth(); var days = to.getUTCDate() - from.getUTCDate(); if (days < 0) { months -= 1; days += new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 0)).getUTCDate(); } if (months < 0) { years -= 1; months += 12; } return { years: years, months: months, days: days, reverse: reverse }; }

    function renderDatePanel() {
        setInputValue('osCalcDiffStart', state.date.diffStart); setInputValue('osCalcDiffEnd', state.date.diffEnd); setInputValue('osCalcOffsetBase', state.date.offsetBase); setInputValue('osCalcOffsetAmount', state.date.offsetAmount); setInputValue('osCalcHelperDate', state.date.helperDate);
        var unitSelect = document.getElementById('osCalcOffsetUnit'); if (unitSelect) unitSelect.value = state.date.offsetUnit;
        setHtml('osCalcDiffOutput', state.date.lastDiffResult || '<div class="os-calc-empty">Choose two dates to compare.</div>');
        setHtml('osCalcOffsetOutput', state.date.lastOffsetResult || '<div class="os-calc-empty">Choose a base date and a duration.</div>');
        renderDateHelper();
        renderNamedHistory('osCalcDateHistory', state.date.history);
    }

    function calculateDateDifference() {
        var start = parseIsoDate(state.date.diffStart), end = parseIsoDate(state.date.diffEnd);
        if (!start || !end) { state.date.lastDiffResult = '<div class="os-calc-empty">Enter both dates in the difference section.</div>'; renderDatePanel(); return; }
        var diffDays = Math.round((end - start) / 86400000); var span = calendarSpan(start, end);
        state.date.lastDiffResult = '<div><strong>Signed days:</strong> ' + escapeHtml(String(diffDays)) + '</div><div><strong>Absolute days:</strong> ' + escapeHtml(String(Math.abs(diffDays))) + '</div><div><strong>Approx. weeks:</strong> ' + escapeHtml(formatNumber(Math.abs(diffDays) / 7)) + '</div><div><strong>Calendar span:</strong> ' + escapeHtml(span.years + 'y ' + span.months + 'm ' + span.days + 'd') + '</div>';
        addHistoryEntry('date', 'Diff ' + state.date.diffStart + ' ? ' + state.date.diffEnd, String(diffDays) + ' days'); renderDatePanel(); scheduleSave();
    }

    function calculateDateOffset(direction) {
        var base = parseIsoDate(state.date.offsetBase), amount = Number(state.date.offsetAmount);
        if (!base || !isFinite(amount)) { state.date.lastOffsetResult = '<div class="os-calc-empty">Enter a base date and numeric amount.</div>'; renderDatePanel(); return; }
        var result = addDuration(base, amount * direction, state.date.offsetUnit);
        state.date.lastOffsetResult = '<div><strong>Result:</strong> ' + escapeHtml(formatIsoDate(result)) + '</div><div><strong>Weekday:</strong> ' + escapeHtml(weekdayName(result)) + '</div>';
        addHistoryEntry('date', (direction > 0 ? 'Add ' : 'Subtract ') + amount + ' ' + state.date.offsetUnit, formatIsoDate(result)); renderDatePanel(); scheduleSave();
    }

    function renderDateHelper() {
        var output = document.getElementById('osCalcHelperOutput'); if (!output) return;
        var helper = parseIsoDate(state.date.helperDate || state.date.offsetBase);
        output.innerHTML = !helper ? '<div class="os-calc-empty">Choose a date to inspect weekday, day-of-year, and ISO week.</div>' : '<div><strong>Weekday:</strong> ' + escapeHtml(weekdayName(helper)) + '</div><div><strong>Day of year:</strong> ' + escapeHtml(String(dayOfYear(helper))) + '</div><div><strong>ISO week:</strong> ' + escapeHtml(String(isoWeekNumber(helper))) + '</div><div><strong>Quarter:</strong> Q' + escapeHtml(String(Math.floor(helper.getUTCMonth() / 3) + 1)) + '</div><div><strong>Leap year:</strong> ' + escapeHtml(isLeapYear(helper.getUTCFullYear()) ? 'Yes' : 'No') + '</div>';
    }

    function syncUnitSelections(target) {
        var category = UNIT_CATEGORIES[target.category]; if (!category) { target.category = 'length'; category = UNIT_CATEGORIES[target.category]; }
        var keys = Object.keys(category.units); if (!category.units[target.fromUnit]) target.fromUnit = keys[0]; if (!category.units[target.toUnit]) target.toUnit = keys[Math.min(1, keys.length - 1)];
    }

    function renderUnitsPanel() {
        renderUnitCategorySelect(); renderUnitSelects(); setInputValue('osCalcUnitValue', state.units.value); setHtml('osCalcUnitResult', state.units.result || '<div class="os-calc-empty">Enter a value and choose units.</div>'); renderNamedHistory('osCalcUnitHistory', state.units.history);
    }

    function renderUnitCategorySelect() {
        var select = document.getElementById('osCalcUnitCategory'); if (!select) return;
        select.innerHTML = Object.keys(UNIT_CATEGORIES).map(function (key) { return '<option value="' + escapeHtml(key) + '" ' + (state.units.category === key ? 'selected' : '') + '>' + escapeHtml(UNIT_CATEGORIES[key].label) + '</option>'; }).join('');
    }

    function renderUnitSelects() {
        var category = UNIT_CATEGORIES[state.units.category]; if (!category) return;
        var options = Object.keys(category.units).map(function (key) { return { key: key, label: category.units[key].label }; });
        setHtml('osCalcUnitFrom', options.map(function (option) { return '<option value="' + escapeHtml(option.key) + '" ' + (state.units.fromUnit === option.key ? 'selected' : '') + '>' + escapeHtml(option.label) + '</option>'; }).join(''));
        setHtml('osCalcUnitTo', options.map(function (option) { return '<option value="' + escapeHtml(option.key) + '" ' + (state.units.toUnit === option.key ? 'selected' : '') + '>' + escapeHtml(option.label) + '</option>'; }).join(''));
    }

    function renderUnitsResult() {
        setHtml('osCalcUnitResult', state.units.result || '<div class="os-calc-empty">Enter a value and choose units.</div>');
    }

    function convertUnits(recordHistory, rerenderPanel) {
        syncUnitSelections(state.units);
        var category = UNIT_CATEGORIES[state.units.category]; var from = category.units[state.units.fromUnit]; var to = category.units[state.units.toUnit]; var value = Number(state.units.value);
        if (!isFinite(value)) { state.units.result = '<div class="os-calc-empty">Enter a numeric value.</div>'; if (rerenderPanel !== false) renderUnitsPanel(); else renderUnitsResult(); return; }
        var converted = to.fromBase(from.toBase(value));
        state.units.result = '<div class="os-calc-unit-output-value">' + escapeHtml(formatNumber(converted)) + '</div><div class="os-calc-unit-output-meta">' + escapeHtml(from.label + ' ? ' + to.label) + '</div>';
        if (rerenderPanel !== false) renderUnitsPanel(); else renderUnitsResult();
        if (recordHistory) addHistoryEntry('units', category.label + ': ' + value + ' ' + state.units.fromUnit, formatNumber(converted) + ' ' + state.units.toUnit);
        scheduleSave();
    }

    function swapUnits() { var tmp = state.units.fromUnit; state.units.fromUnit = state.units.toUnit; state.units.toUnit = tmp; renderUnitSelects(); convertUnits(false, false); scheduleSave(); }

    function resetCalculatorState() {
        state = createDefaultState(); maybePopulateDateDefaults(); renderAll(); saveStateNow();
    }

    function calculateExpression() {
        var exprInput = document.getElementById('calcExpression'); if (!exprInput) return;
        var expression = exprInput.value.trim(); if (!expression) { setText('calcResultValue', '0'); return; }
        syncExpressionFromField();
        try {
            if (state.activeMode === 'programmer') {
                var programmerResult = normalizeProgrammerResult(evaluateProgrammerExpression(expression));
                state.programmer.lastResult = programmerResult.toString();
                setText('calcResultValue', state.programmer.base === 'DEC' ? formatProgrammerDecimal(programmerResult) : formatProgrammerBase(programmerResult, programmerBaseToInt(state.programmer.base)));
                addHistoryEntry('programmer', expression, getText('calcResultValue'));
                renderProgrammerPanel();
            } else {
                var result = evaluateScientificExpression(expression, {});
                state.global.ans = result;
                setText('calcResultValue', formatNumber(result));
                addHistoryEntry(state.activeMode, expression, formatNumber(result));
            }
            renderHeader();
            scheduleSave();
        } catch (error) {
            setText('calcResultValue', 'Error');
            addHistoryEntry(state.activeMode, expression, 'Error', error.message);
        }
    }

    function evaluateScientificExpression(expression, scope) {
        return evaluateMathAst(parseScientificExpression(expression), Object.assign({ Ans: Number(state.global.ans || 0) }, scope || {}));
    }

    function tokenizeScientific(source) {
        var tokens = []; var i = 0;
        while (i < source.length) {
            var char = source[i];
            if (/\s/.test(char)) { i += 1; continue; }
            if (/[0-9.]/.test(char)) { var start = i; i += 1; while (i < source.length && /[0-9.]/.test(source[i])) i += 1; tokens.push({ type: 'number', value: source.slice(start, i) }); continue; }
            if (/[A-Za-z_]/.test(char)) { var identStart = i; i += 1; while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) i += 1; tokens.push({ type: 'ident', value: source.slice(identStart, i) }); continue; }
            if (char === ',' || '+-*/^!%()'.indexOf(char) !== -1) { tokens.push({ type: 'op', value: char }); i += 1; continue; }
            throw new Error('Unsupported token "' + char + '"');
        }
        return tokens;
    }

    function parseScientificExpression(source) {
        var tokens = tokenizeScientific(String(source || '')); var index = 0;
        function peek() { return tokens[index]; }
        function consume(expected) { var token = tokens[index]; if (!token || (expected && token.value !== expected)) throw new Error(expected ? ('Expected "' + expected + '"') : 'Unexpected end'); index += 1; return token; }
        function parseExpr() { return parseAddSub(); }
        function parseAddSub() { var node = parseMulDiv(); while (peek() && (peek().value === '+' || peek().value === '-')) { var op = consume().value; node = { type: 'binary', op: op, left: node, right: parseMulDiv() }; } return node; }
        function parseMulDiv() { var node = parsePower(); while (peek() && (peek().value === '*' || peek().value === '/' || (peek().type === 'ident' && String(peek().value).toLowerCase() === 'mod'))) { var token = consume(); node = { type: 'binary', op: token.type === 'ident' ? 'mod' : token.value, left: node, right: parsePower() }; } return node; }
        function parsePower() { var node = parseUnary(); if (peek() && peek().value === '^') { consume('^'); node = { type: 'binary', op: '^', left: node, right: parsePower() }; } return node; }
        function parseUnary() { if (peek() && (peek().value === '+' || peek().value === '-')) return { type: 'unary', op: consume().value, arg: parseUnary() }; return parsePostfix(); }
        function parsePostfix() { var node = parsePrimary(); while (peek() && (peek().value === '!' || peek().value === '%')) node = { type: 'postfix', op: consume().value, arg: node }; return node; }
        function parsePrimary() {
            var token = peek(); if (!token) throw new Error('Unexpected end of expression');
            if (token.type === 'number') { consume(); return { type: 'number', value: Number(token.value) }; }
            if (token.value === '(') { consume('('); var node = parseExpr(); consume(')'); return node; }
            if (token.type === 'ident') {
                var name = consume().value;
                if (peek() && peek().value === '(') {
                    consume('('); var args = [];
                    if (!peek() || peek().value !== ')') {
                        do { args.push(parseExpr()); if (!peek() || peek().value !== ',') break; consume(','); } while (true);
                    }
                    consume(')');
                    return { type: 'call', name: name, args: args };
                }
                return { type: 'name', name: name };
            }
            throw new Error('Unexpected token "' + token.value + '"');
        }
        var ast = parseExpr(); if (index < tokens.length) throw new Error('Unexpected token "' + tokens[index].value + '"'); return ast;
    }

    function evaluateMathAst(node, scope) {
        if (node.type === 'number') return node.value;
        if (node.type === 'name') {
            var lowered = String(node.name).toLowerCase();
            if (lowered === 'pi') return Math.PI;
            if (lowered === 'e') return Math.E;
            if (node.name in scope) return Number(scope[node.name]);
            if (lowered in lowercaseScope(scope)) return Number(lowercaseScope(scope)[lowered]);
            throw new Error('Unknown symbol "' + node.name + '"');
        }
        if (node.type === 'unary') { var unaryValue = evaluateMathAst(node.arg, scope); return node.op === '-' ? -unaryValue : unaryValue; }
        if (node.type === 'postfix') { var postfixValue = evaluateMathAst(node.arg, scope); if (node.op === '%') return postfixValue / 100; if (node.op === '!') return factorial(postfixValue); throw new Error('Unsupported postfix operator'); }
        if (node.type === 'binary') {
            var left = evaluateMathAst(node.left, scope); var right = evaluateMathAst(node.right, scope);
            if (node.op === '+') return left + right; if (node.op === '-') return left - right; if (node.op === '*') return left * right; if (node.op === '/') return left / right; if (node.op === '^') return Math.pow(left, right); if (node.op === 'mod') return left % right;
            throw new Error('Unsupported operator "' + node.op + '"');
        }
        if (node.type === 'call') return callScientificFunction(node.name, node.args.map(function (arg) { return evaluateMathAst(arg, scope); }));
        throw new Error('Unknown AST node');
    }

    function lowercaseScope(scope) { var out = {}; Object.keys(scope || {}).forEach(function (key) { out[String(key).toLowerCase()] = scope[key]; }); return out; }
    function toRadians(value) { return state.global.angleMode === 'DEG' ? value * Math.PI / 180 : value; }
    function fromRadians(value) { return state.global.angleMode === 'DEG' ? value * 180 / Math.PI : value; }
    function factorial(value) { if (!isFinite(value) || value < 0 || Math.floor(value) !== value) throw new Error('Factorial expects a non-negative integer'); var result = 1; for (var i = 2; i <= value; i++) result *= i; return result; }
    function callScientificFunction(name, args) { var fn = String(name).toLowerCase(); if (fn === 'sin') return Math.sin(toRadians(args[0])); if (fn === 'cos') return Math.cos(toRadians(args[0])); if (fn === 'tan') return Math.tan(toRadians(args[0])); if (fn === 'asin') return fromRadians(Math.asin(args[0])); if (fn === 'acos') return fromRadians(Math.acos(args[0])); if (fn === 'atan') return fromRadians(Math.atan(args[0])); if (fn === 'log') return Math.log10(args[0]); if (fn === 'ln') return Math.log(args[0]); if (fn === 'exp') return Math.exp(args[0]); if (fn === 'sqrt') return Math.sqrt(args[0]); if (fn === 'cbrt') return Math.cbrt(args[0]); if (fn === 'abs') return Math.abs(args[0]); if (fn === 'floor') return Math.floor(args[0]); if (fn === 'ceil') return Math.ceil(args[0]); if (fn === 'round') return Math.round(args[0]); if (fn === 'sign') return Math.sign(args[0]); if (fn === 'pow') return Math.pow(args[0], args[1]); if (fn === 'min') return Math.min.apply(Math, args); if (fn === 'max') return Math.max.apply(Math, args); throw new Error('Unknown function "' + name + '"'); }

    function programmerBaseToInt(base) { if (base === 'BIN') return 2; if (base === 'OCT') return 8; if (base === 'HEX') return 16; return 10; }
    function isWordOperator(token, value) { return token && token.type === 'word' && String(token.value).toUpperCase() === value; }
    function validDigitsForBase(text, base) { var pattern = base === 16 ? /^[0-9A-F]+$/ : (base === 10 ? /^[0-9]+$/ : (base === 8 ? /^[0-7]+$/ : /^[0-1]+$/)); return pattern.test(text); }
    function parseBigIntInBase(text, base) { var result = 0n; var factor = BigInt(base); for (var i = 0; i < text.length; i++) { var code = text.charCodeAt(i); var digit = code >= 65 ? (code - 55) : (code - 48); result = (result * factor) + BigInt(digit); } return result; }
    function normalizeProgrammerResult(value) { var bits = BigInt(state.programmer.wordSize || 32); var mod = 1n << bits; var normalized = value % mod; if (normalized < 0) normalized += mod; return normalized; }
    function bigIntToSignedOrUnsigned(value, signed) { var normalized = normalizeProgrammerResult(value); if (!signed) return normalized; var bits = BigInt(state.programmer.wordSize || 32); var signBit = 1n << (bits - 1n); return (normalized & signBit) ? (normalized - (1n << bits)) : normalized; }
    function formatProgrammerDecimal(value) { return bigIntToSignedOrUnsigned(value, state.programmer.signed).toString(); }
    function formatProgrammerBase(value, base) { return normalizeProgrammerResult(value).toString(base).toUpperCase(); }
    function programmerValueBlock(label, value) { return '<div class="os-calc-stat-block"><span class="os-calc-stat-label">' + escapeHtml(label) + '</span><span class="os-calc-stat-value">' + escapeHtml(value) + '</span></div>'; }
    function buildBitGrid(value, wordSize) { return normalizeProgrammerResult(value).toString(2).padStart(wordSize, '0').split('').map(function (bit) { return '<div class="os-calc-bit-cell ' + (bit === '1' ? 'one' : 'zero') + '">' + bit + '</div>'; }).join(''); }
    function isDigitAvailableInBase(token, base) { if (base === 'HEX') return true; if (base === 'DEC') return /^[0-9]$/.test(token); if (base === 'OCT') return /^[0-7]$/.test(token); if (base === 'BIN') return /^[0-1]$/.test(token); return true; }
    function validProgrammerKeyInput(key) { if (/^[0-9()+\-*/%^<>|&~ ]$/.test(key)) return true; if (/^[A-Fa-f]$/.test(key)) return isDigitAvailableInBase(key.toUpperCase(), state.programmer.base); return true; }

    function tokenizeProgrammer(source) {
        var tokens = []; var i = 0;
        while (i < source.length) {
            var char = source[i];
            if (/\s/.test(char)) { i += 1; continue; }
            if (char === '<' && source[i + 1] === '<') { tokens.push({ type: 'op', value: '<<' }); i += 2; continue; }
            if (char === '>' && source[i + 1] === '>') { tokens.push({ type: 'op', value: '>>' }); i += 2; continue; }
            if ('()+-*/%&|^~'.indexOf(char) !== -1) { tokens.push({ type: 'op', value: char }); i += 1; continue; }
            if (/[A-Za-z0-9]/.test(char)) { var start = i; i += 1; while (i < source.length && /[A-Za-z0-9]/.test(source[i])) i += 1; tokens.push({ type: 'word', value: source.slice(start, i) }); continue; }
            throw new Error('Unsupported token "' + char + '"');
        }
        return tokens;
    }

    function parseProgrammerNumber(raw) {
        var text = String(raw).trim().toUpperCase();
        if (text === 'ANS') return normalizeProgrammerResult(parseProgrammerLastResult());
        if (text === 'TRUE') return 1n;
        if (text === 'FALSE') return 0n;
        if (text.indexOf('0X') === 0 || text.indexOf('0B') === 0 || text.indexOf('0O') === 0) return normalizeProgrammerResult(BigInt(text));
        var base = programmerBaseToInt(state.programmer.base);
        if (!validDigitsForBase(text, base)) throw new Error('Digit not available in base ' + state.programmer.base);
        return normalizeProgrammerResult(parseBigIntInBase(text, base));
    }

    function evaluateProgrammerExpression(source) {
        var tokens = tokenizeProgrammer(String(source || '')); var index = 0;
        function peek() { return tokens[index]; }
        function consume() { return tokens[index++]; }
        function parseOr() { var node = parseXor(); while ((peek() && isWordOperator(peek(), 'OR')) || (peek() && peek().value === '|')) { consume(); node = normalizeProgrammerResult(node | parseXor()); } return node; }
        function parseXor() { var node = parseAnd(); while ((peek() && isWordOperator(peek(), 'XOR')) || (peek() && peek().value === '^')) { consume(); node = normalizeProgrammerResult(node ^ parseAnd()); } return node; }
        function parseAnd() { var node = parseShift(); while ((peek() && isWordOperator(peek(), 'AND')) || (peek() && peek().value === '&')) { consume(); node = normalizeProgrammerResult(node & parseShift()); } return node; }
        function parseShift() { var node = parseAdd(); while (peek() && (peek().value === '<<' || peek().value === '>>')) { var op = consume().value; node = op === '<<' ? normalizeProgrammerResult(node << parseAdd()) : normalizeProgrammerResult(node >> parseAdd()); } return node; }
        function parseAdd() { var node = parseMul(); while (peek() && (peek().value === '+' || peek().value === '-')) { var op = consume().value; node = op === '+' ? normalizeProgrammerResult(node + parseMul()) : normalizeProgrammerResult(node - parseMul()); } return node; }
        function parseMul() { var node = parseUnary(); while ((peek() && ['*', '/', '%'].indexOf(peek().value) !== -1) || (peek() && isWordOperator(peek(), 'MOD'))) { var token = consume(); var op = isWordOperator(token, 'MOD') ? '%' : token.value; var rhs = parseUnary(); if (op === '*') node = normalizeProgrammerResult(node * rhs); else if (op === '/') node = normalizeProgrammerResult(node / rhs); else node = normalizeProgrammerResult(node % rhs); } return node; }
        function parseUnary() { if (!peek()) throw new Error('Unexpected end of expression'); if (peek().value === '+') { consume(); return parseUnary(); } if (peek().value === '-') { consume(); return normalizeProgrammerResult(-parseUnary()); } if (peek().value === '~' || isWordOperator(peek(), 'NOT')) { consume(); return normalizeProgrammerResult(~parseUnary()); } return parsePrimary(); }
        function parsePrimary() { var token = peek(); if (!token) throw new Error('Unexpected end of expression'); if (token.value === '(') { consume(); var node = parseOr(); if (!peek() || peek().value !== ')') throw new Error('Expected )'); consume(); return node; } consume(); return parseProgrammerNumber(token.value); }
        var result = parseOr(); if (index < tokens.length) throw new Error('Unexpected token "' + tokens[index].value + '"'); return normalizeProgrammerResult(result);
    }

    function insertIntoExpression(expr, insertion) { var start = expr.selectionStart; var end = expr.selectionEnd; expr.setRangeText(insertion, start, end, 'end'); expr.focus(); }
    function backspaceExpression(expr) { var start = expr.selectionStart, end = expr.selectionEnd; if (start !== end) expr.setRangeText('', start, end, 'end'); else if (start > 0) expr.setRangeText('', start - 1, start, 'end'); }
    function getText(id) { var el = document.getElementById(id); return el ? el.textContent : ''; }
    function setText(id, value) { var el = document.getElementById(id); if (el) el.textContent = value == null ? '' : value; }
    function setHtml(id, html) { var el = document.getElementById(id); if (el) el.innerHTML = html; }
    function setInputValue(id, value) {
        var el = document.getElementById(id);
        var next = String(value == null ? '' : value);
        if (!el) return;
        if (document.activeElement === el) return;
        if (String(el.value) !== next) el.value = next;
    }
    function toggleHidden(id, hidden) { var el = document.getElementById(id); if (!el) return; if (hidden) el.setAttribute('hidden', 'hidden'); else el.removeAttribute('hidden'); }

    function onGraphMouseMove(event) {
        if (state.activeMode !== 'graphing' || !graphCanvas) return;
        var rect = graphCanvas.getBoundingClientRect(); var world = canvasToWorld(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
        var row = findGraphRow(state.graphing.selectedRowId) || state.graphing.rows.find(function (item) { return item.enabled && item.type === 'cartesian'; });
        if (!row || row.type !== 'cartesian') { state.graphing.traceMessage = 'Trace: select an enabled Cartesian row'; renderGraphTrace(); return; }
        try { var compiled = compileActiveGraphRows().find(function (entry) { return entry.row.id === row.id && entry.type === 'cartesian' && !entry.error; }); if (!compiled) throw new Error('compile'); var y = evaluateMathAst(compiled.astA, { x: world.x, t: world.x, theta: world.x, Ans: state.global.ans }); state.graphing.traceMessage = row.label + ': x=' + formatNumber(world.x) + ', y=' + formatNumber(y); } catch (error) { state.graphing.traceMessage = 'Trace: invalid function'; }
        renderGraphTrace();
    }

    function onGraphMouseLeave() {
        state.graphing.traceMessage = 'Trace idle';
        renderGraphTrace();
    }

    function onGraphWheel(event) {
        if (state.activeMode !== 'graphing' || !graphCanvas) return;
        event.preventDefault();
        var rect = graphCanvas.getBoundingClientRect(); var point = canvasToWorld(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height); var zoom = event.deltaY < 0 ? 0.88 : 1.12; var view = state.graphing.view; var xSpan = (view.xMax - view.xMin) * zoom; var ySpan = (view.yMax - view.yMin) * zoom; var xRatio = (point.x - view.xMin) / (view.xMax - view.xMin); var yRatio = (view.yMax - point.y) / (view.yMax - view.yMin);
        state.graphing.view.xMin = point.x - (xSpan * xRatio); state.graphing.view.xMax = state.graphing.view.xMin + xSpan; state.graphing.view.yMax = point.y + (ySpan * yRatio); state.graphing.view.yMin = state.graphing.view.yMax - ySpan;
        renderGraphInputs(); renderGraphCanvas(); scheduleSave();
    }

    function onGraphMouseDown(event) { if (state.activeMode !== 'graphing') return; dragState.active = true; dragState.lastX = event.clientX; dragState.lastY = event.clientY; }
    function onGraphMouseDrag(event) { if (!dragState.active || state.activeMode !== 'graphing' || !graphCanvas) return; var rect = graphCanvas.getBoundingClientRect(); var dx = event.clientX - dragState.lastX; var dy = event.clientY - dragState.lastY; dragState.lastX = event.clientX; dragState.lastY = event.clientY; var view = state.graphing.view; var xSpan = view.xMax - view.xMin; var ySpan = view.yMax - view.yMin; var xDelta = -(dx / rect.width) * xSpan; var yDelta = (dy / rect.height) * ySpan; state.graphing.view.xMin += xDelta; state.graphing.view.xMax += xDelta; state.graphing.view.yMin += yDelta; state.graphing.view.yMax += yDelta; renderGraphInputs(); renderGraphCanvas(); }
    function onGraphMouseUp() { if (!dragState.active) return; dragState.active = false; scheduleSave(); }

    function maybePopulateDateDefaults() {
        var today = new Date(); var todayIso = formatIsoDate(today);
        if (!state.date.diffStart) state.date.diffStart = todayIso; if (!state.date.diffEnd) state.date.diffEnd = todayIso; if (!state.date.offsetBase) state.date.offsetBase = todayIso; if (!state.date.helperDate) state.date.helperDate = todayIso;
    }

    function loadStateAsync() {
        return waitForStorage().then(function () {
            var saved = readState();
            if (saved) state = ensureStateShape(saved);
            maybePopulateDateDefaults();
            if (hasFocusedEditableField()) {
                scheduleDeferredRender();
                return;
            }
            renderAll();
        });
    }

    function boot() {
        initializeShell();
        if (!contentRoot) return;
        installGlobalOverrides();
        bindShellEvents();
        maybePopulateDateDefaults();
        renderAll();
        loadStateAsync();
    }

    boot();
})();



