(function () {
  'use strict';

  function clean(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function decodeEntities(value) {
    return clean(value).replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (match, entity) => {
      const key = String(entity || '').toLowerCase();
      if (key === 'amp') return '&';
      if (key === 'lt') return '<';
      if (key === 'gt') return '>';
      if (key === 'quot') return '"';
      if (key === 'apos') return "'";
      if (key[0] === '#') {
        const radix = key[1] === 'x' ? 16 : 10;
        const text = key[1] === 'x' ? key.slice(2) : key.slice(1);
        const code = parseInt(text, radix);
        if (Number.isFinite(code)) {
          try {
            return String.fromCodePoint(code);
          } catch (_error) {
            return match;
          }
        }
      }
      return match;
    });
  }

  function attrsFromText(text) {
    const attrs = {};
    String(text || '').replace(/([\w:-]+)\s*=\s*"([^"]*)"/g, (match, key, value) => {
      attrs[key] = decodeEntities(value);
      return match;
    });
    return attrs;
  }

  function parseXmltvTime(value) {
    const raw = clean(value);
    const match = raw.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2})|Z| GMT)?/i);
    if (!match) return 0;
    const base = Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6])
    );
    if (!Number.isFinite(base)) return 0;
    if (!match[7]) return base;
    const sign = match[7] === '+' ? 1 : -1;
    const offsetMs = sign * ((Number(match[8]) * 60) + Number(match[9])) * 60 * 1000;
    return base - offsetMs;
  }

  function firstTagText(block, tagName) {
    const pattern = new RegExp('<' + tagName + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tagName + '>', 'i');
    const match = String(block || '').match(pattern);
    return match ? decodeEntities(match[1].replace(/<[^>]+>/g, ' ')) : '';
  }

  function allTagTexts(block, tagName) {
    const values = [];
    const pattern = new RegExp('<' + tagName + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tagName + '>', 'gi');
    String(block || '').replace(pattern, (match, value) => {
      const text = decodeEntities(String(value || '').replace(/<[^>]+>/g, ' '));
      if (text) values.push(text);
      return match;
    });
    return values;
  }

  function parseWithRegex(xml) {
    const text = String(xml || '');
    const channels = {};
    text.replace(/<channel\b([^>]*)>([\s\S]*?)<\/channel>/gi, (match, attrText, body) => {
      const attrs = attrsFromText(attrText);
      const id = clean(attrs.id);
      if (!id) return match;
      channels[id] = {
        id,
        names: allTagTexts(body, 'display-name'),
        icon: (String(body || '').match(/<icon\b([^>]*)\/?>/i) || [])[1]
          ? clean(attrsFromText((String(body || '').match(/<icon\b([^>]*)\/?>/i) || [])[1]).src)
          : ''
      };
      return match;
    });

    const programs = [];
    text.replace(/<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi, (match, attrText, body) => {
      const attrs = attrsFromText(attrText);
      const channel = clean(attrs.channel);
      const start = parseXmltvTime(attrs.start);
      const stop = parseXmltvTime(attrs.stop);
      const title = firstTagText(body, 'title');
      if (!channel || !start || !title) return match;
      programs.push({
        id: [channel, start, stop, title].join('|'),
        channel,
        start,
        stop: stop && stop > start ? stop : start + 30 * 60 * 1000,
        title,
        subtitle: firstTagText(body, 'sub-title'),
        description: firstTagText(body, 'desc'),
        categories: allTagTexts(body, 'category')
      });
      return match;
    });
    return { channels, programs };
  }

  function parseWithDom(xml) {
    const doc = new DOMParser().parseFromString(String(xml || ''), 'application/xml');
    const parseError = doc.querySelector('parsererror');
    if (parseError) throw new Error('Invalid XMLTV document.');
    const channels = {};
    Array.prototype.forEach.call(doc.querySelectorAll('channel'), (node) => {
      const id = clean(node.getAttribute('id'));
      if (!id) return;
      const names = Array.prototype.map.call(node.querySelectorAll('display-name'), (entry) => clean(entry.textContent)).filter(Boolean);
      const icon = node.querySelector('icon');
      channels[id] = {
        id,
        names,
        icon: clean(icon && icon.getAttribute('src'))
      };
    });
    const programs = [];
    Array.prototype.forEach.call(doc.querySelectorAll('programme'), (node) => {
      const channel = clean(node.getAttribute('channel'));
      const start = parseXmltvTime(node.getAttribute('start'));
      const stop = parseXmltvTime(node.getAttribute('stop'));
      const titleNode = node.querySelector('title');
      const title = clean(titleNode && titleNode.textContent);
      if (!channel || !start || !title) return;
      const subtitleNode = node.querySelector('sub-title');
      const descNode = node.querySelector('desc');
      programs.push({
        id: [channel, start, stop, title].join('|'),
        channel,
        start,
        stop: stop && stop > start ? stop : start + 30 * 60 * 1000,
        title,
        subtitle: clean(subtitleNode && subtitleNode.textContent),
        description: clean(descNode && descNode.textContent),
        categories: Array.prototype.map.call(node.querySelectorAll('category'), (entry) => clean(entry.textContent)).filter(Boolean)
      });
    });
    return { channels, programs };
  }

  function parseXmltv(xml) {
    if (typeof DOMParser !== 'undefined') return parseWithDom(xml);
    return parseWithRegex(xml);
  }

  window.VellumXmltvParser = {
    parseXmltv,
    parseXmltvTime
  };

  if (typeof module !== 'undefined') {
    module.exports = window.VellumXmltvParser;
  }
})();
