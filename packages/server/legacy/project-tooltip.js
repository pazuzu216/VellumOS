/* Project-owned implementation of the legacy stm/htm interface. */
(function (root) {
    'use strict';
    root.Text = Array.isArray(root.Text) ? root.Text : [];
    root.Style = Array.isArray(root.Style) ? root.Style : [];
    var layer, settings, visible = false, pointer = { x: 0, y: 0 };

    function number(value, fallback) {
        var parsed = Number(value);
        return isFinite(parsed) && parsed >= 0 ? parsed : fallback;
    }
    function hide(force) {
        if (!force && settings && settings[11] === 'sticky') return;
        visible = false;
        if (layer) layer.style.visibility = 'hidden';
    }
    function place() {
        if (!visible || !layer) return;
        var s = settings, gap = 8;
        var width = layer.getBoundingClientRect().width;
        var height = layer.getBoundingClientRect().height;
        var x = pointer.x + number(s[18], 10), y = pointer.y + number(s[19], 10);
        if (s[10] === 'center') x = pointer.x - width / 2;
        if (s[10] === 'left') x = pointer.x - width - number(s[18], 10);
        if (s[10] === 'fixed' || s[10] === 'float') { x = number(s[18], 10); y = number(s[19], 10); }
        else if (y + height > root.innerHeight - gap) y = pointer.y - height - gap;
        layer.style.left = Math.max(gap, Math.min(x, root.innerWidth - width - gap)) + 'px';
        layer.style.top = Math.max(gap, Math.min(y, root.innerHeight - height - gap)) + 'px';
    }
    function section(html, color, background, image, font, size, alignment, padding) {
        var node = document.createElement('div');
        // Legacy callers supply formatted help. No script strings or eval are used.
        node.innerHTML = html == null ? '' : String(html);
        node.style.color = color || 'black';
        node.style.backgroundColor = background || 'white';
        if (image) node.style.backgroundImage = 'url(' + JSON.stringify(String(image)) + ')';
        node.style.fontFamily = font || 'sans-serif';
        node.style.fontSize = (8 + Math.min(7, number(size, 2)) * 2) + 'px';
        node.style.textAlign = alignment || 'left';
        node.style.padding = number(padding, 4) + 'px';
        return node;
    }
    root.stm = function (text, style) {
        if (!Array.isArray(text) || !Array.isArray(style)) return;
        settings = style.slice();
        settings[10] = String(style[10] || 'right').toLowerCase();
        settings[11] = String(style[11] || '').toLowerCase();
        style = settings;
        layer = document.getElementById('TipLayer');
        if (!layer) { layer = document.createElement('div'); layer.id = 'TipLayer'; document.body.appendChild(layer); }
        layer.replaceChildren();
        Object.assign(layer.style, { position: 'fixed', zIndex: '2147483646', boxSizing: 'border-box',
            visibility: 'visible', width: Math.min(number(style[14], 200), Math.max(0, root.innerWidth - 16)) + 'px',
            maxHeight: Math.max(0, root.innerHeight - 16) + 'px', overflow: 'auto', overflowWrap: 'anywhere',
            border: number(style[16], 1) + 'px solid ' + (style[2] || 'black'),
            opacity: String(Math.min(100, number(style[22], 100)) / 100),
            pointerEvents: style[11] === 'sticky' ? 'auto' : 'none' });
        if (text[0]) {
            var title = section(text[0], style[0], style[2], style[4], style[8], style[12], style[6], style[17]);
            title.style.fontWeight = 'bold'; layer.appendChild(title);
        }
        var body = section(text[1], style[1], style[3], style[5], style[9], style[13], style[7], style[17]);
        body.style.minHeight = number(style[15], 0) + 'px'; layer.appendChild(body);
        if (style[11] === 'sticky') {
            var close = document.createElement('button');
            close.type = 'button'; close.textContent = '\u00d7'; close.title = 'Close'; close.setAttribute('aria-label', 'Close');
            close.addEventListener('click', function () { hide(true); }); layer.appendChild(close);
        }
        visible = true; place();
    };
    root.htm = function () { hide(false); };
    root.stickyhide = function () { hide(true); };
    document.addEventListener('mousemove', function (event) {
        pointer.x = event.clientX; pointer.y = event.clientY;
        if (!settings || settings[11] !== 'sticky') place();
    });
    root.addEventListener('resize', function () {
        if (visible) {
            layer.style.width = Math.min(number(settings[14], 200), Math.max(0, root.innerWidth - 16)) + 'px';
            layer.style.maxHeight = Math.max(0, root.innerHeight - 16) + 'px'; place();
        }
    });
})(window);
