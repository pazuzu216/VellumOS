(function () {
  'use strict';

  function text(value) {
    return String(value == null ? '' : value).trim();
  }

  function clean(value) {
    return text(value).replace(/\s+/g, ' ');
  }

  function parseJsonText(value, label, status) {
    const sourceLabel = clean(label) || 'XC response';
    const httpStatus = Math.max(0, Number(status) || 0);
    const statusSuffix = httpStatus ? ' (HTTP ' + httpStatus + ')' : '';
    const body = String(value == null ? '' : value).replace(/^\uFEFF/, '').trim();
    if (!body) {
      throw new Error(sourceLabel + ' was empty' + statusSuffix + '. The server or provider may have closed the request early.');
    }
    try {
      return JSON.parse(body);
    } catch (_error) {
      throw new Error(sourceLabel + ' contained invalid or incomplete JSON' + statusSuffix + '.');
    }
  }

  function urlConstructor() {
    if (window && typeof window.URL === 'function') return window.URL;
    if (typeof URL === 'function') return URL;
    return null;
  }

  function normalizeServerUrl(value) {
    let raw = text(value);
    if (!raw) return '';
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = 'https://' + raw;
    const Url = urlConstructor();
    if (!Url) return '';
    try {
      const parsed = new Url(raw);
      if (parsed.protocol !== 'https:') return '';
      if (!parsed.hostname || parsed.username || parsed.password) return '';
      parsed.search = '';
      parsed.hash = '';
      parsed.pathname = parsed.pathname
        .replace(/\/(?:player_api|get|xmltv)\.php\/?$/i, '')
        .replace(/\/+$/, '');
      return parsed.origin + (parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '');
    } catch (_error) {
      return '';
    }
  }

  function normalizeConfig(source) {
    const raw = source || {};
    const serverUrl = normalizeServerUrl(raw.serverUrl || raw.url);
    const username = text(raw.username);
    const password = text(raw.password);
    if (!serverUrl || !username || !password) return null;
    return {
      serverUrl,
      username,
      password,
      outputFormat: ['auto', 'm3u8', 'ts'].includes(text(raw.outputFormat).toLowerCase())
        ? text(raw.outputFormat).toLowerCase()
        : 'auto'
    };
  }

  function playerApiUrl(source, action, params) {
    const config = normalizeConfig(source);
    const Url = urlConstructor();
    if (!config || !Url) return '';
    const url = new Url(config.serverUrl + '/player_api.php');
    url.searchParams.set('username', config.username);
    url.searchParams.set('password', config.password);
    if (text(action)) url.searchParams.set('action', text(action));
    Object.keys(params || {}).forEach((key) => {
      const value = text(params[key]);
      if (value) url.searchParams.set(key, value);
    });
    return url.toString();
  }

  function xmltvUrl(source) {
    const config = normalizeConfig(source);
    const Url = urlConstructor();
    if (!config || !Url) return '';
    const url = new Url(config.serverUrl + '/xmltv.php');
    url.searchParams.set('username', config.username);
    url.searchParams.set('password', config.password);
    return url.toString();
  }

  function userInfo(payload) {
    return payload && payload.user_info && typeof payload.user_info === 'object'
      ? payload.user_info
      : {};
  }

  function isAuthenticated(payload) {
    const info = userInfo(payload);
    if (info.auth !== undefined && info.auth !== null && info.auth !== '') {
      return info.auth === true || String(info.auth) === '1';
    }
    return clean(info.status).toLowerCase() === 'active';
  }

  function authenticationError(payload) {
    const info = userInfo(payload);
    const status = clean(info.status);
    if (status) return 'XC account status is ' + status + '.';
    const message = clean(payload && (payload.message || payload.error));
    return message ? ('XC login failed: ' + message + '.') : 'XC login was rejected.';
  }

  function accountSummary(payload) {
    const info = userInfo(payload);
    const expiresSeconds = Math.max(0, Number(info.exp_date) || 0);
    return {
      status: clean(info.status) || (isAuthenticated(payload) ? 'Active' : 'Unknown'),
      expiresAt: expiresSeconds ? expiresSeconds * 1000 : 0,
      activeConnections: Math.max(0, Number(info.active_cons) || 0),
      maxConnections: Math.max(0, Number(info.max_connections) || 0),
      trial: String(info.is_trial) === '1',
      allowedOutputFormats: Array.isArray(info.allowed_output_formats)
        ? info.allowed_output_formats.map((value) => clean(value).toLowerCase()).filter(Boolean)
        : []
    };
  }

  function secureServerUrl(source, payload) {
    const config = normalizeConfig(source);
    if (!config) return '';
    let configured;
    try {
      configured = new URL(config.serverUrl);
    } catch (_error) {
      return '';
    }
    if (configured.protocol === 'https:') return configured.toString().replace(/\/+$/, '');

    const info = payload && payload.server_info && typeof payload.server_info === 'object'
      ? payload.server_info
      : {};
    const httpsPort = Math.max(0, Math.min(65535, Number(info.https_port) || 0));
    const serverProtocol = clean(info.server_protocol).toLowerCase();
    if (!httpsPort && serverProtocol !== 'https') return '';

    configured.protocol = 'https:';
    if (httpsPort) {
      configured.port = httpsPort === 443 ? '' : String(httpsPort);
    } else if (serverProtocol === 'https') {
      const advertisedPort = Math.max(0, Math.min(65535, Number(info.port) || 0));
      configured.port = advertisedPort && advertisedPort !== 443 ? String(advertisedPort) : '';
    }
    return configured.toString().replace(/\/+$/, '');
  }

  function outputFormat(source, authPayload) {
    const config = normalizeConfig(source);
    const requested = config ? config.outputFormat : 'auto';
    if (requested === 'm3u8' || requested === 'ts') return requested;
    const allowed = accountSummary(authPayload).allowedOutputFormats;
    if (!allowed.length || allowed.includes('m3u8')) return 'm3u8';
    if (allowed.includes('ts')) return 'ts';
    return 'm3u8';
  }

  function streamUrl(source, streamId, format) {
    const config = normalizeConfig(source);
    const id = text(streamId);
    const extension = text(format).toLowerCase() === 'ts' ? 'ts' : 'm3u8';
    if (!config || !id) return '';
    return config.serverUrl
      + '/live/' + encodeURIComponent(config.username)
      + '/' + encodeURIComponent(config.password)
      + '/' + encodeURIComponent(id)
      + '.' + extension;
  }

  function categoryMap(payload) {
    const map = new Map();
    const categories = Array.isArray(payload)
      ? payload
      : payload && Array.isArray(payload.categories)
        ? payload.categories
        : [];
    categories.forEach((entry) => {
      const id = text(entry && entry.category_id);
      const name = clean(entry && entry.category_name);
      if (id && name) map.set(id, name);
    });
    return map;
  }

  function liveStreams(payload) {
    if (Array.isArray(payload)) return payload;
    if (payload && Array.isArray(payload.live_streams)) return payload.live_streams;
    return [];
  }

  function channelsFromLiveStreams(streamPayload, categoryPayload, source, authPayload) {
    const categories = categoryMap(categoryPayload);
    const format = outputFormat(source, authPayload);
    const config = normalizeConfig(source);
    const secureUrl = secureServerUrl(source, authPayload);
    const seen = new Set();
    return liveStreams(streamPayload).map((entry) => {
      const streamId = text(entry && entry.stream_id);
      if (!streamId || seen.has(streamId)) return null;
      seen.add(streamId);
      const category = categories.get(text(entry.category_id)) || clean(entry.category_name) || 'XC Live';
      const languages = clean(entry.language || entry.language_name)
        .split(/[;,|]/)
        .map(clean)
        .filter(Boolean);
      return {
        id: clean(entry.epg_channel_id) || 'xc-live-' + streamId,
        name: clean(entry.name) || 'XC channel ' + streamId,
        url: streamUrl(source, streamId, format),
        logo: text(entry.stream_icon),
        country: clean(entry.country) || 'Unknown',
        language: languages.join(', '),
        languages,
        category,
        categories: [category],
        group: category,
        xcStreamId: streamId,
        xcEpgChannelId: clean(entry.epg_channel_id),
        xcArchive: String(entry.tv_archive) === '1',
        xcArchiveDuration: Math.max(0, Number(entry.tv_archive_duration) || 0),
        xcOutputFormat: format,
        xcServerUrl: config ? config.serverUrl : '',
        xcSecureServerUrl: secureUrl
      };
    }).filter((channel) => channel && channel.url);
  }

  window.VellumXcApi = {
    normalizeServerUrl,
    normalizeConfig,
    parseJsonText,
    playerApiUrl,
    xmltvUrl,
    isAuthenticated,
    authenticationError,
    accountSummary,
    secureServerUrl,
    outputFormat,
    streamUrl,
    categoryMap,
    channelsFromLiveStreams
  };

  if (typeof module !== 'undefined') {
    module.exports = window.VellumXcApi;
  }
})();
