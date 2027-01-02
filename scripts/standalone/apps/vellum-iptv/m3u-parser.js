(function () {
  'use strict';

  function clean(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function splitGroups(value) {
    return clean(value).split(/[;,|]/).map(clean).filter(Boolean);
  }

  function parseExtinf(line) {
    const text = String(line || '');
    const comma = text.indexOf(',');
    const head = comma >= 0 ? text.slice(0, comma) : text;
    const title = comma >= 0 ? text.slice(comma + 1).trim() : '';
    const attrs = {};
    head.replace(/([\w-]+)="([^"]*)"/g, (match, key, value) => {
      attrs[key] = value;
      return match;
    });
    return { attrs, title };
  }

  function countryFromChannel(attrs, source) {
    const direct = clean(attrs['tvg-country'] || attrs.country);
    if (direct) return direct.toUpperCase();
    const id = clean(attrs['tvg-id']);
    const idMatch = id.match(/@([A-Z]{2})(?:$|[._-])/i) || id.match(/\.([a-z]{2})@/i);
    if (idMatch) return idMatch[1].toUpperCase();
    const urlCountry = clean(source && source.countryCode);
    if (urlCountry) return urlCountry.toUpperCase();
    if (source && source.groupMode === 'country') {
      const group = clean(attrs['group-title']);
      if (group) return group;
    }
    return 'Unknown';
  }

  function normalizeUrl(url) {
    return String(url || '').trim();
  }

  function parseM3u(text, options) {
    const opts = options || {};
    const lines = String(text || '').replace(/\r/g, '').split('\n');
    const channels = [];
    let pending = null;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim();
      if (!line) continue;
      if (line.indexOf('#EXTINF') === 0) {
        pending = parseExtinf(line);
        continue;
      }
      if (line[0] === '#') continue;
      const url = normalizeUrl(line);
      if (!url) continue;
      const attrs = pending && pending.attrs || {};
      const name = clean(pending && pending.title || attrs['tvg-name'] || attrs.name || url);
      const categories = opts.source && opts.source.groupMode === 'country'
        ? []
        : splitGroups(attrs['group-title']);
      const languages = splitGroups(attrs['tvg-language'] || attrs.language);
      const country = countryFromChannel(attrs, opts.source || {});
      channels.push({
        id: clean(attrs['tvg-id']) || 'channel-' + channels.length,
        name,
        url,
        logo: normalizeUrl(attrs['tvg-logo']),
        country,
        language: languages.join(', '),
        languages,
        category: categories.join(', '),
        categories,
        group: clean(attrs['group-title']),
        sourceId: clean(opts.source && opts.source.id),
        sourceName: clean(opts.source && opts.source.name)
      });
      pending = null;
    }
    return channels;
  }

  function groupChannelsByCountry(channels) {
    const map = new Map();
    (Array.isArray(channels) ? channels : []).forEach((channel) => {
      const key = clean(channel.country) || 'Unknown';
      const entry = map.get(key) || { country: key, count: 0 };
      entry.count += 1;
      map.set(key, entry);
    });
    return Array.from(map.values()).sort((a, b) => a.country.localeCompare(b.country));
  }

  window.VellumM3uParser = {
    parseM3u,
    groupChannelsByCountry
  };

  if (typeof module !== 'undefined') {
    module.exports = window.VellumM3uParser;
  }
})();
