(function () {
  'use strict';

  const DEFAULT_SOURCE_ID = 'free-tv-global';
  const DEFAULT_SOURCES = [
    {
      id: DEFAULT_SOURCE_ID,
      name: 'Free-TV - curated global',
      url: 'https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8',
      readonly: true,
      groupMode: 'country',
      qualityHint: 'curated'
    },
    {
      id: 'iptv-org-country',
      name: 'iptv-org - all public channels',
      url: 'https://iptv-org.github.io/iptv/index.country.m3u',
      readonly: true,
      groupMode: 'country',
      qualityHint: 'large-community'
    }
  ];

  function clean(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function credential(value) {
    return String(value == null ? '' : value).trim();
  }

  function normalizeXcServerUrl(value) {
    const api = window.VellumXcApi;
    if (api && typeof api.normalizeServerUrl === 'function') {
      return api.normalizeServerUrl(value);
    }
    return clean(value).replace(/\/+$/, '');
  }

  function makeId(name) {
    const base = clean(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'source';
    return 'custom-' + base + '-' + Math.random().toString(36).slice(2, 7);
  }

  function normalizeSource(source) {
    const raw = source || {};
    const type = clean(raw.type || raw.kind).toLowerCase() === 'xc' ? 'xc' : 'm3u';
    const url = clean(raw.url);
    const serverUrl = type === 'xc' ? normalizeXcServerUrl(raw.serverUrl || raw.url) : '';
    const username = type === 'xc' ? credential(raw.username) : '';
    const password = type === 'xc' ? credential(raw.password) : '';
    if (type === 'xc' ? (!serverUrl || !username || !password) : !url) return null;
    return {
      id: clean(raw.id) || makeId(raw.name || serverUrl || url),
      name: clean(raw.name) || serverUrl || url,
      type,
      url: type === 'xc' ? '' : url,
      serverUrl,
      username,
      password,
      outputFormat: ['auto', 'm3u8', 'ts'].includes(clean(raw.outputFormat).toLowerCase())
        ? clean(raw.outputFormat).toLowerCase()
        : 'auto',
      readonly: raw.readonly === true,
      inlineText: String(raw.inlineText || ''),
      importedAt: Math.max(0, Number(raw.importedAt) || 0),
      importedFileName: clean(raw.importedFileName),
      groupMode: clean(raw.groupMode),
      countryCode: clean(raw.countryCode).toUpperCase(),
      qualityHint: clean(raw.qualityHint),
      countryMapText: String(raw.countryMapText || ''),
      categoryMapText: String(raw.categoryMapText || ''),
      enabledInMerge: raw.enabledInMerge === false ? false : true
    };
  }

  function normalizeSources(customSources) {
    const seen = new Set();
    const result = [];
    DEFAULT_SOURCES.concat(Array.isArray(customSources) ? customSources : []).forEach((source) => {
      const normalized = normalizeSource(source);
      if (!normalized || seen.has(normalized.id)) return;
      seen.add(normalized.id);
      result.push(normalized);
    });
    return result;
  }

  function addCustomSource(customSources, name, url) {
    const normalized = normalizeSource({
      id: makeId(name || url),
      name: name || url,
      url,
      readonly: false
    });
    if (!normalized) return null;
    const next = (Array.isArray(customSources) ? customSources : []).filter((source) => clean(source.url) !== normalized.url);
    next.push(normalized);
    return { source: normalized, customSources: next };
  }

  function addInlineSource(customSources, name, text, fileName) {
    const sourceName = clean(name || fileName || 'Imported M3U');
    const normalized = normalizeSource({
      id: makeId(sourceName),
      name: sourceName,
      url: 'local:m3u:' + Date.now().toString(36),
      inlineText: String(text || ''),
      importedAt: Date.now(),
      importedFileName: fileName || '',
      readonly: false
    });
    if (!normalized || !normalized.inlineText.trim()) return null;
    const next = (Array.isArray(customSources) ? customSources : []).filter((source) => clean(source.name) !== normalized.name);
    next.push(normalized);
    return { source: normalized, customSources: next };
  }

  function addXcSource(customSources, name, serverUrl, username, password, outputFormat) {
    const normalizedServerUrl = normalizeXcServerUrl(serverUrl);
    const normalizedUsername = credential(username);
    const existing = (Array.isArray(customSources) ? customSources : []).find((source) => {
      const candidate = normalizeSource(source);
      return candidate
        && candidate.type === 'xc'
        && candidate.serverUrl === normalizedServerUrl
        && candidate.username === normalizedUsername;
    });
    const normalized = normalizeSource({
      id: existing && existing.id || makeId(name || normalizedServerUrl),
      name: clean(name) || (existing && existing.name) || normalizedServerUrl,
      type: 'xc',
      serverUrl: normalizedServerUrl,
      username: normalizedUsername,
      password,
      outputFormat,
      readonly: false
    });
    if (!normalized) return null;
    const next = (Array.isArray(customSources) ? customSources : [])
      .filter((source) => clean(source && source.id) !== normalized.id);
    next.push(normalized);
    return {
      source: normalized,
      customSources: next,
      updated: !!existing
    };
  }

  function removeCustomSource(customSources, sourceId) {
    const id = clean(sourceId);
    return (Array.isArray(customSources) ? customSources : []).filter((source) => clean(source.id) !== id);
  }

  window.VellumIptvSourceStore = {
    DEFAULT_SOURCE_ID,
    DEFAULT_SOURCES,
    normalizeSources,
    addCustomSource,
    addXcSource,
    addInlineSource,
    removeCustomSource
  };

  if (typeof module !== 'undefined') {
    module.exports = window.VellumIptvSourceStore;
  }
})();
