(function () {
  'use strict';

  const BUILD = '0.1.51';
  const MERGED_SOURCE_ID = '__merged-enabled-sources';
  const CURATED_SOURCE_ID = '__local-curated-working';
  const SOURCE_EXPORT_VERSION = 1;
  const EPG_SOURCE_EXPORT_VERSION = 1;
  const EPG_MATCH_EXPORT_VERSION = 1;
  const STORAGE_KEY = 'vellum-iptv.settings.v1';
  const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  const EPG_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
  const FETCH_TIMEOUT_MS = 45000;
  const MAX_LOG_LINES = 80;
  const MAX_RECENTS = 18;
  const MAX_EPG_PROGRAMS_PER_CHANNEL = 80;
  const MAX_GUIDE_ROWS = 420;
  const MAX_RENDERED_CHANNEL_ROWS = 320;
  const CHANNEL_RENDER_BATCH_SIZE = 40;
  const MAX_CHANNEL_CONNECT_ATTEMPTS = 3;
  const HLS_PREFLIGHT_TIMEOUT_MS = 5000;
  const VIDEO_LOAD_TIMEOUT_MS = 12000;
  const HLS_SAFE_MAX_BUFFER_LENGTH = 60;
  const HLS_SAFE_MAX_MAX_BUFFER_LENGTH = 120;
  const HLS_SAFE_MAX_BACK_BUFFER_LENGTH = 120;
  const HLS_SAFE_MAX_BUFFER_SIZE_BYTES = 30 * 1000 * 1000;
  const AUTO_EPG_MATCH_MIN_SCORE = 90;
  const BATCH_TEST_CONCURRENCY = 3;
  const DEFAULT_BATCH_TEST_LIMIT = 50;
  const MAX_BATCH_TEST_LIMIT = 300;
  const SMART_CHANNEL_PROFILES = [
    { id: 'news', label: 'News', hints: ['news', 'nyheter', 'actualites', 'noticias', 'nachrichten', 'nieuws'] },
    { id: 'sports', label: 'Sports', hints: ['sport', 'sports', 'fotball', 'football', 'soccer'] },
    { id: 'kids', label: 'Kids', hints: ['kids', 'children', 'barn', 'cartoon', 'junior'] },
    { id: 'radio', label: 'Radio', hints: ['radio', 'fm', 'audio'] },
    { id: 'norway', label: 'Norway', country: 'NO', hints: ['norway', 'norge', 'norwegian', 'norsk'] },
    { id: 'working', label: 'Working locally', health: 'working' }
  ];
  const PLAYBACK_PRESETS = {
    normal: {
      playbackEngine: 'auto',
      lowLatencyMode: true,
      maxBufferLength: 30,
      maxMaxBufferLength: 120,
      backBufferLength: 60,
      liveSyncSeconds: 18,
      liveMaxLatencySeconds: 60,
      enableWorker: true,
      capLevelToPlayerSize: true,
      conservativeRecovery: false
    },
    lowLatency: {
      playbackEngine: 'auto',
      lowLatencyMode: true,
      maxBufferLength: 12,
      maxMaxBufferLength: 30,
      backBufferLength: 30,
      liveSyncSeconds: 6,
      liveMaxLatencySeconds: 18,
      enableWorker: true,
      capLevelToPlayerSize: true,
      conservativeRecovery: false
    },
    stable: {
      playbackEngine: 'auto',
      lowLatencyMode: false,
      maxBufferLength: 90,
      maxMaxBufferLength: 300,
      backBufferLength: 180,
      liveSyncSeconds: 30,
      liveMaxLatencySeconds: 120,
      enableWorker: true,
      capLevelToPlayerSize: false,
      conservativeRecovery: true
    },
    compatibility: {
      playbackEngine: 'native',
      lowLatencyMode: false,
      maxBufferLength: 60,
      maxMaxBufferLength: 180,
      backBufferLength: 120,
      liveSyncSeconds: 24,
      liveMaxLatencySeconds: 90,
      enableWorker: false,
      capLevelToPlayerSize: false,
      conservativeRecovery: true
    }
  };

  const Bridge = window.VellumIptvHostBridge;
  const Parser = window.VellumM3uParser;
  const XmltvParser = window.VellumXmltvParser;
  const XcApi = window.VellumXcApi;
  const SourceStore = window.VellumIptvSourceStore;
  const LEGACY_SOURCE_MIGRATIONS = {
    'iptv-org-norway': { sourceId: 'iptv-org-country', category: 'NO' },
    'iptv-org-sweden': { sourceId: 'iptv-org-country', category: 'SE' },
    'iptv-org-denmark': { sourceId: 'iptv-org-country', category: 'DK' },
    'iptv-org-news': { sourceId: 'iptv-org-country', category: 'News' }
  };
  const els = {};
  const state = {
    hls: null,
    mpegtsPlayer: null,
    sources: [],
    customSources: [],
    sourceId: '',
    enabledSourceIds: [],
    sourceMappings: {},
    selectedChannelKey: '',
    loadedChannelKey: '',
    selectedGuideProgramKey: '',
    autoMutedChannelKey: '',
    channels: [],
    countries: [],
    categories: [],
    languages: [],
    pendingImportPreview: null,
    epgSources: [],
    activeEpgSourceId: '',
    epg: {
      sourceName: '',
      sourceUrl: '',
      loadedAt: 0,
      channelNames: {},
      channelIdsByName: {},
      programsByChannel: {},
      programCount: 0,
      status: 'No XMLTV guide loaded.'
    },
    cache: {},
    favorites: {},
    epgReminders: [],
    reminderTimers: new Map(),
    channelProfiles: {},
    recent: [],
    sourceLoadSeq: 0,
    channelLoadSeq: 0,
    channelLoadAbort: null,
    channelRenderSeq: 0,
    diagnostics: {
      playback: '-',
      tracks: '-',
      webAudio: '-',
      compatibility: '-',
      buffer: '-',
      liveWindow: '-',
      mediaSession: '-',
      lastError: '-'
    },
    audioSync: {
      context: null,
      source: null,
      delayNode: null,
      gainNode: null,
      graphReady: false,
      graphFailed: false,
      status: 'Select a channel to configure sync.'
    },
    liveSync: {
      status: 'Live sync has not run for this channel.'
    },
    batchTest: {
      active: false,
      cancelRequested: false,
      runId: 0,
      scope: 'visible',
      total: 0,
      completed: 0,
      ok: 0,
      problems: 0,
      current: ''
    },
    loading: false,
    openPanelMenu: '',
    sourceFormMode: 'm3u',
    settings: {
      sourceId: '',
      selectedCountry: '',
      search: '',
      category: '',
      language: '',
      profileFilter: '',
      favoritesOnly: false,
      favoriteZapper: false,
      showHidden: false,
      qualitySort: true,
      autoHideDead: true,
      autoHideFailureCount: 3,
      focusMode: false,
      wideLayout: true,
      idleWorkspace: true,
      sidePanelModeVersion: 2,
      showSourcePanel: false,
      showDetailsPanel: false,
      showDiagnostics: true,
      allowPictureInPicture: false,
      volume: 0.8,
      muted: false,
      customSources: [],
      enabledSourceIds: [],
      sourceMappings: {},
      favorites: {},
      epgReminders: [],
      channelProfiles: {},
      playbackCompatibility: defaultPlaybackCompatibility(),
      recent: [],
      cache: {},
      epgUrl: '',
      epgName: '',
      epgView: 'channels',
      epgScope: 'all',
      epgReviewFilter: 'problems',
      epgSources: [],
      activeEpgSourceId: '',
      epgCache: null
    }
  };
  const xcActivity = {
    active: false,
    token: 0,
    startedAt: 0,
    timer: 0,
    label: '',
    detail: '',
    mode: 'loading'
  };

  function $(id) {
    return document.getElementById(id);
  }

  function collectElements() {
    [
      'appShell', 'topStatus', 'sourcesMenuBtn', 'detailsMenuBtn', 'focusModeBtn', 'settingsBtn', 'reloadBtn', 'copyUrlBtn', 'sourceSelect', 'customSourceUrlInput',
      'm3uSourceModeBtn', 'xcSourceModeBtn', 'm3uSourceForm', 'xcSourceForm',
      'xcServerUrlInput', 'xcUsernameInput', 'xcPasswordInput', 'xcOutputFormatSelect',
      'testXcBtn', 'addXcSourceBtn', 'loadXcEpgBtn', 'xcStatus',
      'xcActivity', 'xcActivityLabel', 'xcActivityDetail', 'xcActivityMode', 'xcActivityElapsed',
      'settingsDialog', 'settingsCloseBtn', 'wideLayoutInput', 'idleWorkspaceInput',
      'showSourcePanelInput', 'showDetailsPanelInput', 'showDiagnosticsInput', 'resetLayoutBtn',
      'customSourceNameInput', 'addSourceBtn', 'importM3uBtn', 'importMetadataM3uBtn', 'fallbackM3uFileInput', 'fallbackMetadataM3uFileInput',
      'importPreviewPanel', 'importPreviewSummary', 'importPreviewDetails', 'confirmImportM3uBtn', 'cancelImportM3uBtn',
      'removeSourceBtn', 'sourceHint', 'sourceCacheStatus', 'sourceUpdatedStatus',
      'clearSourceCacheBtn', 'sourceManagerList', 'sourceMappingTitle',
      'countryMapInput', 'categoryMapInput', 'saveSourceMappingBtn',
      'exportSourcesBtn', 'importSourcesBtn', 'exportCuratedBtn', 'exportFavoritesM3uBtn',
      'exportMyListM3uBtn', 'fallbackSourceConfigFileInput', 'metadataImportStatus',
      'epgCountPill', 'epgSourceSelect', 'epgSourceUrlInput', 'epgSourceNameInput', 'loadEpgBtn',
      'importXmltvBtn', 'saveEpgSourceBtn', 'loadSavedEpgBtn', 'removeEpgSourceBtn',
      'exportEpgMatchesBtn', 'importEpgMatchesBtn', 'clearEpgBtn', 'autoMatchVisibleEpgBtn', 'clearRemindersBtn',
      'fallbackXmltvFileInput', 'fallbackEpgMatchFileInput', 'epgStatus', 'epgBulkMatchStatus',
      'epgReviewFilterSelect', 'epgReviewSummary', 'epgReviewList', 'reminderStatus', 'reminderList',
      'video', 'videoStage', 'stageOverlay', 'stageControls',
      'playPauseBtn', 'stopBtn', 'busyIndicator', 'nowPlayingLabel', 'muteBtn',
      'volumeInput', 'fullscreenBtn', 'overlayPlayPauseBtn', 'overlayMuteBtn', 'overlayLiveEdgeBtn',
      'pipBtn', 'overlayFullscreenBtn', 'overlayNowPlayingLabel',
      'searchInput', 'categoryFilterLabel', 'categorySelect', 'languageSelect', 'profileFilterSelect',
      'favoritesOnlyInput', 'favoriteZapperInput', 'showHiddenInput', 'qualitySortInput',
      'autoHideDeadInput', 'autoHideFailureCountInput', 'channelList', 'channelCountPill', 'channelDetails',
      'channelsTabBtn', 'guideTabBtn', 'guideScopeSelect', 'guideSummary', 'guidePanel',
      'guideProgramDetails', 'guideProgramWatchBtn', 'guideProgramReminderBtn',
      'favoriteBtn', 'hideChannelBtn', 'worksForMeBtn', 'openUrlBtn', 'testChannelBtn', 'openVideoSyncBtn', 'channelTestStatus',
      'batchTestScopeSelect', 'batchTestLimitInput', 'startBatchTestBtn', 'cancelBatchTestBtn', 'batchTestStatus',
      'alternativePanel', 'alternativeSelect', 'pinAlternativeBtn', 'testAlternativeBtn', 'testAllAlternativesBtn', 'alternativeStatus',
      'epgMatchPanel', 'epgChannelSelect', 'bestEpgMatchBtn', 'pinEpgMatchBtn', 'verifyEpgMatchBtn', 'autoEpgMatchBtn', 'epgMatchStatus',
      'audioTrackSelect', 'subtitleTrackSelect', 'aspectModeSelect', 'zoomInput', 'zoomLabel',
      'channelProfileInput', 'addChannelProfileBtn', 'channelProfileList',
      'autoMuteOnLoadInput', 'deinterlaceHintInput', 'audioSyncEnabledInput',
      'audioDelayInput', 'audioDelayLabel', 'audioDelayMinusBtn', 'audioDelayPlusBtn', 'audioDelayResetBtn',
      'liveSyncInput', 'syncNowBtn', 'liveEdgeBtn', 'audioSyncStatus', 'liveSyncStatus', 'channelVolumeStatus', 'resetProfileBtn',
      'compatOverrideInput', 'compatPresetSelect', 'playbackEngineSelect', 'lowLatencyInput',
      'enableWorkerInput', 'capLevelToPlayerSizeInput', 'conservativeRecoveryInput', 'allowPiPInput',
      'maxBufferLengthInput', 'maxMaxBufferLengthInput', 'backBufferLengthInput',
      'hlsLiveSyncInput', 'hlsLiveMaxLatencyInput', 'resetCompatibilityBtn',
      'reloadWithCompatibilityBtn', 'playbackHelpSummary', 'tryNativePlaybackBtn', 'tryHlsJsPlaybackBtn',
      'tryStablePlaybackBtn', 'tryLowLatencyPlaybackBtn', 'tryLastWorkingPlaybackBtn', 'compatibilityStatus',
      'diagnosticsList',
      'recentList', 'clearRecentBtn', 'logOutput',
      'clearLogBtn'
    ].forEach((id) => {
      els[id] = $(id);
    });
  }

  function clean(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function normalizeProfileTag(value) {
    return clean(value)
      .toLowerCase()
      .replace(/[æä]/g, 'ae')
      .replace(/[øö]/g, 'o')
      .replace(/[åáà]/g, 'a')
      .replace(/&/g, 'and')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
  }

  function profileTagLabel(value) {
    const raw = clean(value);
    if (!raw) return '';
    const smart = SMART_CHANNEL_PROFILES.find((profile) => profile.id === raw || ('smart:' + profile.id) === raw);
    if (smart) return smart.label;
    return raw
      .replace(/^tag:/, '')
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  let regionDisplayNames = null;

  function formatCountryName(value) {
    const raw = clean(value);
    if (!raw) return '';
    if (!/^[A-Z]{2}$/i.test(raw)) return raw;
    const code = raw.toUpperCase();
    try {
      if (!regionDisplayNames && typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
        const languages = typeof navigator !== 'undefined' && navigator.languages && navigator.languages.length
          ? navigator.languages
          : [typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en'];
        regionDisplayNames = new Intl.DisplayNames(languages, { type: 'region' });
      }
      const label = regionDisplayNames && regionDisplayNames.of(code);
      return clean(label) || code;
    } catch (_error) {
      return code;
    }
  }

  function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, number));
  }

  function clampInteger(value, min, max, fallback) {
    return Math.round(clampNumber(value, min, max, fallback));
  }

  function defaultPlaybackCompatibility() {
    return Object.assign({ preset: 'normal' }, PLAYBACK_PRESETS.normal);
  }

  function normalizePlaybackCompatibility(input, fallback) {
    const base = Object.assign(defaultPlaybackCompatibility(), fallback || {});
    const raw = input && typeof input === 'object' ? input : {};
    const preset = PLAYBACK_PRESETS[raw.preset] ? raw.preset : (PLAYBACK_PRESETS[base.preset] ? base.preset : 'normal');
    const presetDefaults = Object.assign({}, PLAYBACK_PRESETS[preset]);
    const next = Object.assign({}, base, presetDefaults, raw, { preset });
    if (!['auto', 'native', 'hlsjs'].includes(next.playbackEngine)) next.playbackEngine = presetDefaults.playbackEngine || 'auto';
    next.lowLatencyMode = next.lowLatencyMode !== false;
    next.enableWorker = next.enableWorker !== false;
    next.capLevelToPlayerSize = next.capLevelToPlayerSize !== false;
    next.conservativeRecovery = next.conservativeRecovery === true;
    next.maxBufferLength = clampInteger(next.maxBufferLength, 5, 600, presetDefaults.maxBufferLength);
    next.maxMaxBufferLength = clampInteger(next.maxMaxBufferLength, next.maxBufferLength, 900, Math.max(presetDefaults.maxMaxBufferLength, next.maxBufferLength));
    next.backBufferLength = clampInteger(next.backBufferLength, 0, 900, presetDefaults.backBufferLength);
    next.liveSyncSeconds = clampInteger(next.liveSyncSeconds, 3, 300, presetDefaults.liveSyncSeconds);
    next.liveMaxLatencySeconds = clampInteger(
      next.liveMaxLatencySeconds,
      next.liveSyncSeconds + 1,
      600,
      Math.max(presetDefaults.liveMaxLatencySeconds, next.liveSyncSeconds + 1)
    );
    return next;
  }

  function playbackPresetLabel(id) {
    return {
      normal: 'Normal',
      lowLatency: 'Low latency live',
      stable: 'Stable / large buffer',
      compatibility: 'Compatibility mode'
    }[id] || id;
  }

  function sourceById(id) {
    const sourceId = clean(id);
    if (sourceId === MERGED_SOURCE_ID) {
      return {
        id: MERGED_SOURCE_ID,
        name: 'Merged selected sources',
        readonly: true,
        virtual: true,
        groupMode: 'country',
        qualityHint: 'merged'
      };
    }
    if (sourceId === CURATED_SOURCE_ID) {
      return {
        id: CURATED_SOURCE_ID,
        name: 'Local curated working',
        readonly: true,
        virtual: true,
        curated: true,
        groupMode: 'country',
        qualityHint: 'curated-local'
      };
    }
    return state.sources.find((source) => source.id === sourceId) || state.sources[0] || null;
  }

  function selectedSource() {
    return sourceById(state.sourceId);
  }

  function isVirtualSource(source) {
    return !!(source && source.virtual);
  }

  function sourceIsXc(source) {
    return !!(source && clean(source.type).toLowerCase() === 'xc');
  }

  function setXcStatus(message, level) {
    if (!els.xcStatus) return;
    els.xcStatus.textContent = String(message || '');
    els.xcStatus.classList.toggle('error', level === 'error');
    els.xcStatus.classList.toggle('success', level === 'success');
  }

  function formatXcElapsed(milliseconds) {
    const totalSeconds = Math.max(0, Math.floor(Number(milliseconds || 0) / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return minutes ? minutes + 'm ' + seconds + 's' : totalSeconds + 's';
  }

  function updateXcControls() {
    const busy = xcActivity.active;
    if (els.testXcBtn) els.testXcBtn.disabled = busy;
    if (els.addXcSourceBtn) els.addXcSourceBtn.disabled = busy;
    if (els.loadXcEpgBtn) els.loadXcEpgBtn.disabled = busy || !sourceIsXc(selectedSource());
    if (els.xcSourceForm) els.xcSourceForm.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  function renderXcActivity() {
    if (!els.xcActivity) return;
    els.xcActivity.classList.toggle('hidden', !xcActivity.active);
    if (!xcActivity.active) return;
    const elapsed = Date.now() - xcActivity.startedAt;
    const slow = xcActivity.mode === 'waiting' && elapsed >= 15000;
    const verySlow = xcActivity.mode === 'waiting' && elapsed >= 45000;
    let detail = xcActivity.detail;
    if (verySlow) {
      detail += ' The provider is very slow, but the request is still active.';
    } else if (slow) {
      detail += ' Still waiting; the request has not stopped.';
    }
    if (els.xcActivityLabel) els.xcActivityLabel.textContent = xcActivity.label;
    if (els.xcActivityDetail) els.xcActivityDetail.textContent = detail;
    if (els.xcActivityMode) {
      els.xcActivityMode.textContent = xcActivity.mode === 'waiting'
        ? (verySlow ? 'Slow' : 'Waiting')
        : xcActivity.mode === 'retrying'
          ? 'Retrying'
          : 'Loading';
    }
    if (els.xcActivityElapsed) els.xcActivityElapsed.textContent = formatXcElapsed(elapsed);
    els.xcActivity.classList.toggle('waiting', xcActivity.mode === 'waiting');
    els.xcActivity.classList.toggle('slow', slow);
  }

  function beginXcActivity(label, detail) {
    xcActivity.active = true;
    xcActivity.token += 1;
    xcActivity.startedAt = Date.now();
    xcActivity.label = clean(label) || 'Loading XC data';
    xcActivity.detail = clean(detail) || 'Preparing request.';
    xcActivity.mode = 'loading';
    if (xcActivity.timer) window.clearInterval(xcActivity.timer);
    xcActivity.timer = window.setInterval(renderXcActivity, 500);
    updateXcControls();
    renderXcActivity();
    return xcActivity.token;
  }

  function updateXcActivity(detail, mode) {
    if (!xcActivity.active) return;
    xcActivity.detail = clean(detail) || xcActivity.detail;
    xcActivity.mode = mode === 'waiting' || mode === 'retrying' ? mode : 'loading';
    renderXcActivity();
  }

  function endXcActivity(token) {
    if (!xcActivity.active || Number(token) !== xcActivity.token) return;
    xcActivity.active = false;
    if (xcActivity.timer) window.clearInterval(xcActivity.timer);
    xcActivity.timer = 0;
    renderXcActivity();
    updateXcControls();
  }

  function setSourceFormMode(mode) {
    state.sourceFormMode = mode === 'xc' ? 'xc' : 'm3u';
    const xc = state.sourceFormMode === 'xc';
    if (els.m3uSourceForm) els.m3uSourceForm.classList.toggle('hidden', xc);
    if (els.xcSourceForm) els.xcSourceForm.classList.toggle('hidden', !xc);
    if (els.m3uSourceModeBtn) els.m3uSourceModeBtn.setAttribute('aria-selected', xc ? 'false' : 'true');
    if (els.xcSourceModeBtn) els.xcSourceModeBtn.setAttribute('aria-selected', xc ? 'true' : 'false');
    updateXcControls();
  }

  function xcSourceFromInputs() {
    if (!XcApi || typeof XcApi.normalizeConfig !== 'function') return null;
    const config = XcApi.normalizeConfig({
      serverUrl: els.xcServerUrlInput && els.xcServerUrlInput.value,
      username: els.xcUsernameInput && els.xcUsernameInput.value,
      password: els.xcPasswordInput && els.xcPasswordInput.value,
      outputFormat: els.xcOutputFormatSelect && els.xcOutputFormatSelect.value
    });
    if (!config) return null;
    return Object.assign({
      type: 'xc',
      name: clean(els.customSourceNameInput && els.customSourceNameInput.value) || config.serverUrl
    }, config);
  }

  function populateSourceFormForSelection() {
    const source = selectedSource();
    if (!sourceIsXc(source)) {
      setSourceFormMode('m3u');
      return;
    }
    setSourceFormMode('xc');
    if (els.customSourceNameInput) els.customSourceNameInput.value = source.name || '';
    if (els.xcServerUrlInput) els.xcServerUrlInput.value = source.serverUrl || '';
    if (els.xcUsernameInput) els.xcUsernameInput.value = source.username || '';
    if (els.xcPasswordInput) els.xcPasswordInput.value = source.password || '';
    if (els.xcOutputFormatSelect) els.xcOutputFormatSelect.value = source.outputFormat || 'auto';
    const cache = state.cache[source.id];
    const account = cache && cache.xcAccount;
    if (account) {
      const connectionText = account.maxConnections
        ? account.activeConnections + '/' + account.maxConnections + ' connection(s)'
        : account.activeConnections + ' active connection(s)';
      setXcStatus(account.status + ' - ' + connectionText
        + (account.expiresAt ? ' - expires ' + formatDateTime(account.expiresAt) : ''), 'success');
    } else {
      setXcStatus('Saved XC login. Test or reload to verify it.');
    }
  }

  function sourceExists(sourceId) {
    const id = clean(sourceId);
    return id === MERGED_SOURCE_ID || id === CURATED_SOURCE_ID || state.sources.some((source) => source.id === id);
  }

  function normalizedEnabledSourceIds(ids) {
    const seen = new Set();
    const result = [];
    (Array.isArray(ids) ? ids : []).forEach((id) => {
      const cleanId = clean(id);
      if (!cleanId || seen.has(cleanId) || !state.sources.some((source) => source.id === cleanId)) return;
      seen.add(cleanId);
      result.push(cleanId);
    });
    if (!result.length && state.sources.length) result.push(SourceStore.DEFAULT_SOURCE_ID);
    return result;
  }

  function mergeSources() {
    const enabled = new Set(normalizedEnabledSourceIds(state.enabledSourceIds));
    return state.sources.filter((source) => enabled.has(source.id));
  }

  function parseMappingText(text) {
    const map = new Map();
    String(text || '').split(/\r?\n|;/).forEach((line) => {
      const raw = clean(line);
      if (!raw || raw.startsWith('#')) return;
      const parts = raw.split(/\s*(?:=>|=|:)\s*/);
      if (parts.length < 2) return;
      const from = clean(parts.shift());
      const to = clean(parts.join('='));
      if (!from || !to) return;
      map.set(from, to);
      map.set(from.toLowerCase(), to);
      map.set(from.toUpperCase(), to);
    });
    return map;
  }

  function sourceMapping(source) {
    const raw = source || {};
    const stored = state.sourceMappings && state.sourceMappings[raw.id] && typeof state.sourceMappings[raw.id] === 'object'
      ? state.sourceMappings[raw.id]
      : {};
    return {
      countryMapText: String(stored.countryMapText !== undefined ? stored.countryMapText : raw.countryMapText || ''),
      categoryMapText: String(stored.categoryMapText !== undefined ? stored.categoryMapText : raw.categoryMapText || '')
    };
  }

  function mapWithText(value, mappingText) {
    const raw = clean(value);
    if (!raw) return raw;
    const map = parseMappingText(mappingText);
    return map.get(raw) || map.get(raw.toLowerCase()) || map.get(raw.toUpperCase()) || raw;
  }

  function mapWithParsed(value, map) {
    const raw = clean(value);
    if (!raw) return raw;
    return map.get(raw) || map.get(raw.toLowerCase()) || map.get(raw.toUpperCase()) || raw;
  }

  function sourceUsesCountryFilter(source) {
    return !!(source || selectedSource() || {}).groupMode && clean((source || selectedSource()).groupMode) === 'country';
  }

  function channelKey(channel) {
    return [channel.sourceId || state.sourceId, channel.id || '', channel.name || '', channel.url || ''].join('|');
  }

  function profileKey(channel) {
    if (!channel) return '';
    const stableId = clean(channel.id);
    const source = clean(channel.sourceId || state.sourceId);
    const base = stableId || [channel.name || '', channel.country || '', channel.url || ''].join('|');
    let hash = 0;
    for (let index = 0; index < base.length; index += 1) {
      hash = ((hash << 5) - hash + base.charCodeAt(index)) | 0;
    }
    return source + ':' + (stableId || Math.abs(hash).toString(36));
  }

  function defaultProfile() {
    return {
      favorite: false,
      hidden: false,
      profileTags: [],
      audioTrack: 'auto',
      subtitleTrack: 'off',
      preferredAlternativeUrl: '',
      aspectMode: 'contain',
      zoomPercent: 100,
      autoMuteOnLoad: false,
      deinterlaceHint: false,
      audioSyncEnabled: false,
      audioDelayMs: 0,
      liveSyncSeconds: 18,
      lastResyncAt: 0,
      lastResyncReason: '',
      epgChannelId: '',
      epgVerifiedChannelId: '',
      epgVerifiedAt: 0,
      metadataName: '',
      metadataLogo: '',
      metadataCountry: '',
      metadataCategory: '',
      metadataLanguage: '',
      metadataCategories: [],
      metadataLanguages: [],
      metadataSourceName: '',
      metadataImportedAt: 0,
      playbackOverride: false,
      playbackCompatibility: null,
      volume: null,
      muted: null,
      working: false,
      dead: false,
      healthScore: 0,
      failureCount: 0,
      lastWorkedAt: 0,
      lastFailureAt: 0,
      lastFailureType: '',
      lastTest: null,
      lastWorkingCompatibility: null,
      lastWorkingCompatibilityAt: 0,
      updatedAt: Date.now()
    };
  }

  function normalizeAspectMode(value) {
    const mode = clean(value);
    return ['contain', 'cover', 'fill'].includes(mode) ? mode : 'contain';
  }

  function normalizeChannelProfile(profile) {
    const next = Object.assign(defaultProfile(), profile || {});
    const rawTags = Array.isArray(next.profileTags)
      ? next.profileTags
      : clean(next.profileTags).split(/[,\n;]/);
    next.profileTags = Array.from(new Set(rawTags.map(normalizeProfileTag).filter(Boolean))).slice(0, 16);
    next.audioDelayMs = Math.max(-500, Math.min(500, Math.round(Number(next.audioDelayMs) || 0)));
    next.liveSyncSeconds = Math.max(3, Math.min(300, Math.round(Number(next.liveSyncSeconds) || 18)));
    next.audioSyncEnabled = next.audioSyncEnabled === true;
    next.audioTrack = clean(next.audioTrack) || 'auto';
    next.subtitleTrack = clean(next.subtitleTrack) || 'off';
    next.preferredAlternativeUrl = clean(next.preferredAlternativeUrl);
    next.epgChannelId = clean(next.epgChannelId);
    next.epgVerifiedChannelId = clean(next.epgVerifiedChannelId);
    next.epgVerifiedAt = Math.max(0, Number(next.epgVerifiedAt) || 0);
    next.metadataName = clean(next.metadataName);
    next.metadataLogo = clean(next.metadataLogo);
    next.metadataCountry = clean(next.metadataCountry);
    next.metadataCategory = clean(next.metadataCategory);
    next.metadataLanguage = clean(next.metadataLanguage);
    next.metadataCategories = Array.isArray(next.metadataCategories)
      ? next.metadataCategories.map(clean).filter(Boolean).slice(0, 12)
      : (next.metadataCategory ? next.metadataCategory.split(',').map(clean).filter(Boolean).slice(0, 12) : []);
    next.metadataLanguages = Array.isArray(next.metadataLanguages)
      ? next.metadataLanguages.map(clean).filter(Boolean).slice(0, 12)
      : (next.metadataLanguage ? next.metadataLanguage.split(',').map(clean).filter(Boolean).slice(0, 12) : []);
    next.metadataImportedAt = Math.max(0, Number(next.metadataImportedAt) || 0);
    next.aspectMode = normalizeAspectMode(next.aspectMode);
    next.zoomPercent = Math.max(50, Math.min(200, Math.round(Number(next.zoomPercent) || 100)));
    next.autoMuteOnLoad = next.autoMuteOnLoad === true;
    next.deinterlaceHint = next.deinterlaceHint === true;
    next.working = next.working === true;
    next.dead = next.dead === true;
    next.healthScore = Math.max(0, Math.min(100, Math.round(Number(next.healthScore) || 0)));
    next.failureCount = Math.max(0, Math.min(999, Math.round(Number(next.failureCount) || 0)));
    next.lastWorkedAt = Math.max(0, Number(next.lastWorkedAt) || 0);
    next.lastFailureAt = Math.max(0, Number(next.lastFailureAt) || 0);
    next.lastFailureType = clean(next.lastFailureType);
    next.playbackOverride = next.playbackOverride === true;
    next.playbackCompatibility = next.playbackCompatibility
      ? normalizePlaybackCompatibility(next.playbackCompatibility, state.settings.playbackCompatibility)
      : null;
    next.lastWorkingCompatibility = next.lastWorkingCompatibility
      ? normalizePlaybackCompatibility(next.lastWorkingCompatibility, state.settings.playbackCompatibility)
      : null;
    next.lastWorkingCompatibilityAt = Math.max(0, Number(next.lastWorkingCompatibilityAt) || 0);
    return next;
  }

  function storedChannelProfile(channel) {
    const key = profileKey(channel);
    const existing = key && state.channelProfiles[key];
    return existing && typeof existing === 'object' ? existing : null;
  }

  function channelProfile(channel) {
    const key = profileKey(channel);
    if (!key) return defaultProfile();
    const hasExisting = state.channelProfiles[key] && typeof state.channelProfiles[key] === 'object';
    const existing = hasExisting ? state.channelProfiles[key] : {};
    const profile = normalizeChannelProfile(existing);
    if (hasExisting) state.channelProfiles[key] = profile;
    return profile;
  }

  function updateChannelProfile(channel, patch) {
    const key = profileKey(channel);
    if (!key) return null;
    const next = normalizeChannelProfile(Object.assign(channelProfile(channel), patch || {}, { updatedAt: Date.now() }));
    state.channelProfiles[key] = next;
    return next;
  }

  function hasMetadataOverride(profile) {
    return !!(profile && (
      profile.metadataName ||
      profile.metadataLogo ||
      profile.metadataCountry ||
      profile.metadataCategory ||
      profile.metadataLanguage ||
      (Array.isArray(profile.metadataCategories) && profile.metadataCategories.length) ||
      (Array.isArray(profile.metadataLanguages) && profile.metadataLanguages.length)
    ));
  }

  function effectiveChannel(channel) {
    if (!channel) return channel;
    const profile = channelProfile(channel);
    if (!hasMetadataOverride(profile)) return channel;
    const categories = Array.isArray(profile.metadataCategories) && profile.metadataCategories.length
      ? profile.metadataCategories.slice()
      : (Array.isArray(channel.categories) ? channel.categories : []);
    const languages = Array.isArray(profile.metadataLanguages) && profile.metadataLanguages.length
      ? profile.metadataLanguages.slice()
      : (Array.isArray(channel.languages) ? channel.languages : []);
    return Object.assign({}, channel, {
      name: profile.metadataName || channel.name,
      logo: profile.metadataLogo || channel.logo,
      country: profile.metadataCountry || channel.country,
      category: profile.metadataCategory || categories.join(', ') || channel.category,
      categories,
      language: profile.metadataLanguage || languages.join(', ') || channel.language,
      languages,
      metadataSourceName: profile.metadataSourceName,
      metadataImportedAt: profile.metadataImportedAt
    });
  }

  function effectivePlaybackCompatibility(channel) {
    const globalSettings = normalizePlaybackCompatibility(state.settings.playbackCompatibility);
    if (!channel) return globalSettings;
    const profile = channelProfile(channel);
    if (profile.playbackOverride && profile.playbackCompatibility) {
      return normalizePlaybackCompatibility(profile.playbackCompatibility, globalSettings);
    }
    return globalSettings;
  }

  function updatePlaybackCompatibility(channel, patch) {
    const profile = channel ? channelProfile(channel) : null;
    if (profile) {
      const nextProfileSettings = normalizePlaybackCompatibility(Object.assign({}, profile.playbackCompatibility || state.settings.playbackCompatibility, patch || {}));
      updateChannelProfile(channel, {
        playbackOverride: true,
        playbackCompatibility: nextProfileSettings
      });
      return nextProfileSettings;
    }
    state.settings.playbackCompatibility = normalizePlaybackCompatibility(Object.assign({}, state.settings.playbackCompatibility, patch || {}));
    return state.settings.playbackCompatibility;
  }

  function setPlaybackOverride(channel, enabled) {
    if (!channel) return null;
    const profile = channelProfile(channel);
    if (enabled) {
      const settings = normalizePlaybackCompatibility(profile.playbackCompatibility || state.settings.playbackCompatibility);
      updateChannelProfile(channel, {
        playbackOverride: true,
        playbackCompatibility: settings
      });
      return settings;
    }
    updateChannelProfile(channel, {
      playbackOverride: false,
      playbackCompatibility: null
    });
    return state.settings.playbackCompatibility;
  }

  function hlsConfigForChannel(channel) {
    const compatibility = effectivePlaybackCompatibility(channel);
    const maxBufferLength = clampInteger(
      compatibility.maxBufferLength,
      5,
      HLS_SAFE_MAX_BUFFER_LENGTH,
      Math.min(HLS_SAFE_MAX_BUFFER_LENGTH, compatibility.maxBufferLength)
    );
    const maxMaxBufferLength = clampInteger(
      compatibility.maxMaxBufferLength,
      maxBufferLength,
      HLS_SAFE_MAX_MAX_BUFFER_LENGTH,
      Math.max(maxBufferLength, Math.min(HLS_SAFE_MAX_MAX_BUFFER_LENGTH, compatibility.maxMaxBufferLength))
    );
    const backBufferLength = clampInteger(
      compatibility.backBufferLength,
      0,
      HLS_SAFE_MAX_BACK_BUFFER_LENGTH,
      Math.min(HLS_SAFE_MAX_BACK_BUFFER_LENGTH, compatibility.backBufferLength)
    );
    const config = {
      lowLatencyMode: !!compatibility.lowLatencyMode,
      maxBufferLength,
      maxMaxBufferLength,
      backBufferLength,
      maxBufferSize: HLS_SAFE_MAX_BUFFER_SIZE_BYTES,
      enableWorker: !!compatibility.enableWorker,
      capLevelToPlayerSize: !!compatibility.capLevelToPlayerSize,
      manifestLoadingTimeOut: 8000,
      manifestLoadingMaxRetry: 1,
      manifestLoadingRetryDelay: 500,
      levelLoadingTimeOut: 8000,
      levelLoadingMaxRetry: 1,
      levelLoadingRetryDelay: 500,
      fragLoadingTimeOut: 12000,
      fragLoadingMaxRetry: 1,
      fragLoadingRetryDelay: 500,
      appendErrorMaxRetry: 0
    };
    if (compatibility.liveMaxLatencySeconds > compatibility.liveSyncSeconds) {
      config.liveSyncDuration = compatibility.liveSyncSeconds;
      config.liveMaxLatencyDuration = compatibility.liveMaxLatencySeconds;
    }
    return config;
  }

  function yieldToBrowser() {
    return new Promise((resolve) => {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => resolve(), { timeout: 50 });
        return;
      }
      window.setTimeout(resolve, 0);
    });
  }

  function abortActiveChannelLoad() {
    const controller = state.channelLoadAbort;
    state.channelLoadAbort = null;
    if (controller && typeof controller.abort === 'function') {
      try {
        controller.abort();
      } catch (_error) {
        // Ignore abort races.
      }
    }
  }

  async function preflightHlsManifest(url, isCurrent) {
    if (typeof fetch !== 'function' || typeof AbortController !== 'function') {
      await yieldToBrowser();
      return { ok: true, warning: '' };
    }
    if (typeof isCurrent === 'function' && !isCurrent()) throw new Error('Video load cancelled.');
    const controller = new AbortController();
    state.channelLoadAbort = controller;
    const timer = window.setTimeout(() => controller.abort(), HLS_PREFLIGHT_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.apple.mpegurl, application/x-mpegURL, audio/mpegurl, text/plain, */*'
        },
        cache: 'no-store',
        signal: controller.signal
      });
      if (typeof isCurrent === 'function' && !isCurrent()) throw new Error('Video load cancelled.');
      if (!response.ok && response.status !== 206) {
        throw new Error('HLS manifest HTTP ' + response.status + '.');
      }
      const text = await response.text();
      if (typeof isCurrent === 'function' && !isCurrent()) throw new Error('Video load cancelled.');
      await yieldToBrowser();
      if (!String(text || '').includes('#EXTM3U')) {
        throw new Error('HLS manifest did not look valid.');
      }
      return { ok: true, warning: '' };
    } catch (error) {
      if (typeof isCurrent === 'function' && !isCurrent()) throw new Error('Video load cancelled.');
      if (error && error.name === 'AbortError') {
        return { ok: false, warning: 'HLS manifest pre-check timed out; trying browser playback anyway.' };
      }
      const message = String(error && error.message || error || 'HLS manifest could not be read.');
      if (/cancelled/i.test(message)) throw error;
      if (/Failed to fetch|NetworkError|Load failed/i.test(message)) {
        return { ok: false, warning: 'HLS manifest pre-check was blocked by CORS/network; trying browser playback anyway.' };
      }
      throw error;
    } finally {
      window.clearTimeout(timer);
      if (state.channelLoadAbort === controller) state.channelLoadAbort = null;
    }
  }

  async function resolvePlaybackChannelForCompatibility(baseChannel, playbackChannel) {
    return playbackChannel;
  }

  function shouldUseHlsJs(channel, compatibility, video) {
    const url = channel && channel.url;
    if (!isHlsUrl(url) || !window.Hls || !window.Hls.isSupported()) return false;
    const nativeHls = !!(video && video.canPlayType && video.canPlayType('application/vnd.apple.mpegurl'));
    if (compatibility.playbackEngine === 'hlsjs') return true;
    if (compatibility.playbackEngine === 'native' && nativeHls) return false;
    if (compatibility.playbackEngine === 'native' && !nativeHls) return true;
    if (nativeHls) return false;
    return true;
  }

  function formatCompatibilitySummary(settings, actualMode) {
    const mode = actualMode || (settings.playbackEngine === 'hlsjs' ? 'HLS.js' : settings.playbackEngine === 'native' ? 'Native preferred' : 'Auto');
    return playbackPresetLabel(settings.preset) + ' / ' + mode
      + (settings.lowLatencyMode ? ' / low latency' : ' / stable latency')
      + (settings.conservativeRecovery ? ' / recovery' : '');
  }

  function formatBufferSummary(settings) {
    return 'buffer ' + settings.maxBufferLength + 's, max ' + settings.maxMaxBufferLength
      + 's, back ' + settings.backBufferLength + 's, live ' + settings.liveSyncSeconds + '/'
      + settings.liveMaxLatencySeconds + 's';
  }

  function selectedChannel() {
    const key = clean(state.selectedChannelKey || state.loadedChannelKey);
    if (!key) return null;
    return state.channels.find((channel) => channelKey(channel) === key) || null;
  }

  function loadedChannel() {
    const key = clean(state.loadedChannelKey);
    if (!key) return selectedChannel();
    return state.channels.find((channel) => channelKey(channel) === key) || selectedChannel();
  }

  function isHlsUrl(url) {
    const raw = String(url || '');
    if (/\.m3u8(?:[?#].*)?$/i.test(raw)) return true;
    try {
      const nested = new URL(raw, window.location.href).searchParams.get('url') || '';
      return /\.m3u8(?:[?#].*)?$/i.test(nested);
    } catch (error) {
      return false;
    }
  }

  function isMpegTsUrl(url) {
    const raw = String(url || '');
    if (/\.ts(?:[?#].*)?$/i.test(raw)) return true;
    try {
      const nested = new URL(raw, window.location.href).searchParams.get('url') || '';
      return /\.ts(?:[?#].*)?$/i.test(nested);
    } catch (error) {
      return false;
    }
  }

  function isMixedContentPlaybackUrl(url) {
    try {
      const parsed = new URL(String(url || ''), window.location.href);
      return window.location.protocol === 'https:' && parsed.protocol === 'http:';
    } catch (_error) {
      return false;
    }
  }

  function mixedContentPlaybackMessage(url) {
    if (isMixedContentPlaybackUrl(url)) {
      return 'The provider uses HTTP while VellumOS uses HTTPS. The browser blocks that URL; Vellum IPTV will try a direct HTTPS alternative.';
    }
    return '';
  }

  function setBusy(isBusy, label) {
    state.loading = !!isBusy;
    if (els.busyIndicator) {
      els.busyIndicator.classList.toggle('hidden', !isBusy);
      if (label) els.busyIndicator.lastChild.textContent = label;
    }
    if (els.reloadBtn) els.reloadBtn.disabled = isBusy;
    applyLayoutPreferences();
  }

  function setOverlay(title, detail, kind) {
    if (!els.stageOverlay) return;
    if (!title && !detail) {
      els.stageOverlay.classList.add('hidden');
      return;
    }
    els.stageOverlay.classList.remove('hidden');
    els.stageOverlay.classList.toggle('error', kind === 'error');
    els.stageOverlay.innerHTML = '';
    const strong = document.createElement('strong');
    strong.textContent = title || '';
    const span = document.createElement('span');
    span.textContent = detail || '';
    els.stageOverlay.appendChild(strong);
    els.stageOverlay.appendChild(span);
  }

  function log(message, level) {
    if (!els.logOutput) return;
    const line = document.createElement('div');
    line.className = 'log-line' + (level ? ' ' + level : '');
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    line.textContent = time + '  ' + String(message || '');
    els.logOutput.prepend(line);
    while (els.logOutput.children.length > MAX_LOG_LINES) {
      els.logOutput.removeChild(els.logOutput.lastElementChild);
    }
  }

  function formatMeta(channel) {
    const parts = [];
    if (channel.country) parts.push(formatCountryName(channel.country));
    if (channel.category) parts.push(channel.category);
    if (channel.language) parts.push(channel.language);
    return parts.join(' / ') || 'No metadata';
  }

  function formatNowOnTv(channel) {
    const guide = nowNextForChannel(channel);
    if (!guide.current) return 'Now on TV: -';
    return 'Now on TV: ' + formatProgramRange(guide.current) + ' ' + guide.current.title;
  }

  function appendChannelBadge(parent, label, value) {
    const span = document.createElement('span');
    span.className = 'channel-badge';
    span.textContent = label + ': ' + (value || '-');
    parent.appendChild(span);
  }

  function updateTopStatus(text) {
    if (els.topStatus) els.topStatus.textContent = text;
  }

  function formatDateTime(value) {
    const date = new Date(Number(value) || 0);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return '-';
    return date.toLocaleString([], {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function streamFailureLabel(type) {
    switch (clean(type).toLowerCase()) {
      case 'cors': return 'CORS/network blocked';
      case 'codec': return 'unsupported/codec';
      case 'offline': return 'offline';
      case 'timeout': return 'timeout';
      case 'geoblock': return 'geoblock/access denied';
      case 'manual': return 'marked working locally';
      case 'ok': return 'OK';
      default: return 'unknown problem';
    }
  }

  function testResult(ok, type, label, details) {
    return {
      ok: !!ok,
      type: clean(type) || (ok ? 'ok' : 'unknown'),
      label: clean(label) || streamFailureLabel(type || (ok ? 'ok' : 'unknown')),
      details: clean(details)
    };
  }

  function classifyHttpFailure(response) {
    const status = Number(response && response.status) || 0;
    const statusText = clean(response && response.statusText);
    const label = status ? 'HTTP ' + status + (statusText ? ' ' + statusText : '') : 'HTTP error';
    if (status === 401 || status === 403 || status === 451) {
      return testResult(false, 'geoblock', label, 'The provider refused access from this browser/location.');
    }
    if (status === 404 || status === 410 || status >= 500) {
      return testResult(false, 'offline', label, 'The stream endpoint did not answer as a working channel.');
    }
    return testResult(false, 'unknown', label, 'The stream endpoint returned an unexpected HTTP response.');
  }

  function classifyPlayableResponse(response, url) {
    const contentType = clean(response && response.headers && response.headers.get && response.headers.get('content-type'));
    const lowerType = contentType.toLowerCase();
    const lowerUrl = clean(url).toLowerCase();
    if (lowerType.includes('mpegurl') || lowerType.includes('x-mpegurl') || lowerUrl.includes('.m3u8')) {
      return testResult(true, 'ok', 'OK - HLS playlist' + (contentType ? ' (' + contentType + ')' : ''), '');
    }
    if (lowerType.startsWith('video/') || lowerType.includes('mp2t') || lowerType.includes('octet-stream')) {
      return testResult(true, 'ok', 'OK - video data' + (contentType ? ' (' + contentType + ')' : ''), '');
    }
    if (lowerType.includes('text/html') || lowerType.includes('text/plain') || lowerType.includes('json') || lowerType.includes('xml')) {
      return testResult(false, 'codec', 'Unsupported response type' + (contentType ? ': ' + contentType : ''), 'The URL answered, but not with a playable video/HLS stream.');
    }
    return testResult(true, 'ok', 'OK' + (contentType ? ' - ' + contentType : ''), '');
  }

  function classifyFetchFailure(error) {
    const name = String(error && error.name || '');
    const message = clean(error && error.message);
    if (name === 'AbortError') {
      return testResult(false, 'timeout', 'Timeout while testing stream', message);
    }
    return testResult(false, 'cors', 'CORS/network blocked', message || 'Browser fetch could not read the stream. This is commonly CORS, DNS, TLS, or network blocking.');
  }

  function channelHealthSummary(profile) {
    if (!profile) return 'Untested';
    if (profile.dead) {
      return 'Dead: ' + streamFailureLabel(profile.lastFailureType || (profile.lastTest && profile.lastTest.type))
        + (profile.failureCount ? ' (' + profile.failureCount + ' fail)' : '');
    }
    if (profile.working || profile.lastWorkedAt) return 'Works for me' + (profile.healthScore ? ' / score ' + profile.healthScore : '');
    if (profile.lastTest && profile.lastTest.testedAt) {
      return profile.lastTest.ok ? 'Last test OK' : 'Last test problem';
    }
    return 'Untested';
  }

  function formatChannelHealth(profile) {
    if (!profile) return '';
    const parts = [channelHealthSummary(profile)];
    if (profile.lastTest && profile.lastTest.testedAt) {
      parts.push('tested ' + formatDateTime(profile.lastTest.testedAt));
    }
    if (profile.lastWorkedAt) {
      parts.push('last worked ' + formatDateTime(profile.lastWorkedAt));
    }
    return parts.join(' / ');
  }

  function alternativeLabel(baseChannel, alternative) {
    const channel = channelFromAlternative(baseChannel, alternative);
    const profile = channelProfile(channel);
    const parts = [
      clean(channel.sourceName) || 'Source',
      streamFailureLabel(profile.lastFailureType || (profile.lastTest && profile.lastTest.type)),
      profile.working || profile.lastWorkedAt ? 'works' : profile.dead ? 'dead' : 'untested'
    ].filter(Boolean);
    return parts.join(' / ');
  }

  function applyStreamTestResult(channel, result) {
    const now = Date.now();
    const ok = !!(result && result.ok);
    const type = clean(result && result.type) || (ok ? 'ok' : 'unknown');
    const patch = {
      working: ok,
      dead: !ok,
      lastTest: {
        ok,
        type,
        label: clean(result && result.label) || streamFailureLabel(type),
        details: clean(result && result.details),
        testedAt: now
      }
    };
    if (ok) {
      patch.lastWorkedAt = now;
      patch.lastFailureAt = 0;
      patch.lastFailureType = '';
      patch.dead = false;
      patch.failureCount = 0;
      patch.healthScore = Math.min(100, (channelProfile(channel).healthScore || 0) + 20);
    } else {
      const previous = channelProfile(channel);
      const failureCount = Math.max(1, (previous.failureCount || 0) + 1);
      patch.lastFailureAt = now;
      patch.lastFailureType = type;
      patch.failureCount = failureCount;
      patch.dead = failureCount >= autoHideFailureThreshold();
      patch.healthScore = Math.max(0, (previous.healthScore || 0) - 25);
    }
    return updateChannelProfile(channel, patch);
  }

  function markChannelWorks(channel) {
    const now = Date.now();
    return updateChannelProfile(channel, {
      working: true,
      dead: false,
      healthScore: 100,
      failureCount: 0,
      lastWorkedAt: now,
      lastFailureAt: 0,
      lastFailureType: '',
      lastTest: {
        ok: true,
        type: 'manual',
        label: 'Marked works for me',
        details: '',
        testedAt: now
      }
    });
  }

  function markChannelLoaded(channel) {
    const now = Date.now();
    const profile = channelProfile(channel);
    return updateChannelProfile(channel, {
      working: true,
      dead: false,
      healthScore: Math.min(100, Math.max(30, (profile.healthScore || 0) + 10)),
      failureCount: 0,
      lastWorkedAt: now,
      lastFailureAt: 0,
      lastFailureType: '',
      lastTest: profile.lastTest && profile.lastTest.ok ? profile.lastTest : {
        ok: true,
        type: 'playback',
        label: 'Loaded in browser',
        details: '',
        testedAt: now
      }
    });
  }

  function classifyPlaybackFailure(error) {
    const message = String(error && error.message || error || '').toLowerCase();
    if (message.includes('timed out') || message.includes('timeout')) return 'timeout';
    if (message.includes('cors') || message.includes('network')) return 'cors';
    if (message.includes('codec') || message.includes('media')) return 'codec';
    if (message.includes('geo')) return 'geoblock';
    return 'offline';
  }

  function recordChannelLoadFailure(channel, error) {
    const now = Date.now();
    const type = classifyPlaybackFailure(error);
    const profile = channelProfile(channel);
    const failureCount = Math.max(1, (profile.failureCount || 0) + 1);
    return updateChannelProfile(channel, {
      working: false,
      dead: failureCount >= autoHideFailureThreshold(),
      healthScore: Math.max(0, (profile.healthScore || 0) - 15),
      failureCount,
      lastFailureAt: now,
      lastFailureType: type,
      lastTest: {
        ok: false,
        type,
        label: streamFailureLabel(type),
        details: String(error && error.message || error || ''),
        testedAt: now
      }
    });
  }

  function normalizeLookupText(value) {
    return clean(value).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
  }

  function normalizeEpgMatchText(value) {
    return normalizeLookupText(
      clean(value)
        .replace(/\b(HD|FHD|UHD|SD|TV|LIVE)\b/gi, ' ')
        .replace(/\b(channel|canal|kanal)\b/gi, ' ')
    );
  }

  function epgMatchTokens(value) {
    return clean(value)
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/\b(HD|FHD|UHD|SD|TV|LIVE)\b/gi, ' ')
      .split(/[^a-z0-9]+/i)
      .map(clean)
      .filter((token) => token.length >= 2);
  }

  function tokenOverlapScore(left, right) {
    const a = new Set(epgMatchTokens(left));
    const b = new Set(epgMatchTokens(right));
    if (!a.size || !b.size) return 0;
    let overlap = 0;
    a.forEach((token) => {
      if (b.has(token)) overlap += 1;
    });
    return Math.round((overlap / Math.max(a.size, b.size)) * 40);
  }

  function formatClock(value) {
    const date = new Date(Number(value) || 0);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return '--:--';
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatProgramRange(program) {
    if (!program) return '';
    return formatClock(program.start) + '-' + formatClock(program.stop);
  }

  function formatProgramDate(value) {
    const date = new Date(Number(value) || 0);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return '';
    return date.toLocaleDateString([], { weekday: 'short', day: '2-digit', month: '2-digit' });
  }

  function sanitizeProgram(program) {
    const raw = program || {};
    const channel = clean(raw.channel);
    const title = clean(raw.title);
    const start = Number(raw.start) || 0;
    const stop = Number(raw.stop) || 0;
    if (!channel || !title || !start || !stop || stop <= start) return null;
    return {
      id: clean(raw.id) || [channel, start, stop, title].join('|'),
      channel,
      start,
      stop,
      title,
      subtitle: clean(raw.subtitle),
      description: clean(raw.description),
      categories: Array.isArray(raw.categories) ? raw.categories.map(clean).filter(Boolean).slice(0, 8) : []
    };
  }

  function packEpgData(parsed, sourceName, sourceUrl) {
    const now = Date.now();
    const minStart = now - 8 * 60 * 60 * 1000;
    const maxStart = now + 14 * 24 * 60 * 60 * 1000;
    const channels = parsed && parsed.channels && typeof parsed.channels === 'object' ? parsed.channels : {};
    const channelNames = {};
    const channelIdsByName = {};
    Object.keys(channels).forEach((id) => {
      const entry = channels[id] || {};
      const names = Array.isArray(entry.names) ? entry.names.map(clean).filter(Boolean) : [];
      channelNames[id] = names;
      names.forEach((name) => {
        const key = normalizeLookupText(name);
        if (!key) return;
        if (!channelIdsByName[key]) channelIdsByName[key] = [];
        if (!channelIdsByName[key].includes(id)) channelIdsByName[key].push(id);
      });
    });

    const programsByChannel = {};
    (Array.isArray(parsed && parsed.programs) ? parsed.programs : []).forEach((program) => {
      const normalized = sanitizeProgram(program);
      if (!normalized || normalized.stop < minStart || normalized.start > maxStart) return;
      if (!programsByChannel[normalized.channel]) programsByChannel[normalized.channel] = [];
      programsByChannel[normalized.channel].push(normalized);
    });

    let programCount = 0;
    Object.keys(programsByChannel).forEach((id) => {
      programsByChannel[id].sort((a, b) => a.start - b.start || a.stop - b.stop || a.title.localeCompare(b.title));
      programsByChannel[id] = programsByChannel[id].slice(0, MAX_EPG_PROGRAMS_PER_CHANNEL);
      programCount += programsByChannel[id].length;
    });

    return {
      sourceName: clean(sourceName) || 'XMLTV guide',
      sourceUrl: clean(sourceUrl),
      loadedAt: Date.now(),
      channelNames,
      channelIdsByName,
      programsByChannel,
      programCount
    };
  }

  function stableHash(value) {
    const text = String(value || '');
    let hash = 0;
    for (let index = 0; index < text.length; index += 1) {
      hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0;
    }
    return Math.abs(hash).toString(36);
  }

  function epgCachePayload(cache) {
    const raw = cache && typeof cache === 'object' ? cache : {};
    const programCount = Number(raw.programCount) || 0;
    if (!programCount) return null;
    return {
      sourceName: clean(raw.sourceName),
      sourceUrl: clean(raw.sourceUrl),
      loadedAt: Number(raw.loadedAt) || 0,
      channelNames: raw.channelNames && typeof raw.channelNames === 'object' ? raw.channelNames : {},
      channelIdsByName: raw.channelIdsByName && typeof raw.channelIdsByName === 'object' ? raw.channelIdsByName : {},
      programsByChannel: raw.programsByChannel && typeof raw.programsByChannel === 'object' ? raw.programsByChannel : {},
      programCount
    };
  }

  function epgSourceIdFor(name, url) {
    const key = clean(url) || clean(name) || String(Date.now());
    return 'epg-' + stableHash(key.toLowerCase());
  }

  function normalizeEpgSource(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const cache = epgCachePayload(source.epgCache || source.cache);
    const name = clean(source.name || source.sourceName || (cache && cache.sourceName)) || 'XMLTV guide';
    const url = clean(source.url || source.sourceUrl || (cache && cache.sourceUrl));
    return {
      id: clean(source.id) || epgSourceIdFor(name, url),
      name,
      url,
      loadedAt: Math.max(0, Number(source.loadedAt || (cache && cache.loadedAt)) || 0),
      programCount: Math.max(0, Number(source.programCount || (cache && cache.programCount)) || 0),
      epgCache: cache
    };
  }

  function normalizeEpgSources(sources) {
    const map = new Map();
    (Array.isArray(sources) ? sources : []).forEach((entry) => {
      const source = normalizeEpgSource(entry);
      if (!source.id || (!source.url && !source.epgCache)) return;
      map.set(source.id, source);
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  function currentEpgCachePayload() {
    return epgCachePayload({
      sourceName: state.epg.sourceName,
      sourceUrl: state.epg.sourceUrl,
      loadedAt: state.epg.loadedAt,
      channelNames: state.epg.channelNames,
      channelIdsByName: state.epg.channelIdsByName,
      programsByChannel: state.epg.programsByChannel,
      programCount: state.epg.programCount
    });
  }

  function upsertEpgSourceFromCache(cache, preferredName, preferredUrl) {
    const packed = epgCachePayload(cache);
    const name = clean(preferredName || (packed && packed.sourceName)) || 'XMLTV guide';
    const url = clean(preferredUrl || (packed && packed.sourceUrl));
    const id = clean(state.activeEpgSourceId) || epgSourceIdFor(name, url);
    const next = normalizeEpgSource({
      id,
      name,
      url,
      loadedAt: packed ? packed.loadedAt : Date.now(),
      programCount: packed ? packed.programCount : 0,
      epgCache: packed
    });
    const existing = normalizeEpgSources(state.epgSources).filter((source) => source.id !== next.id);
    state.epgSources = normalizeEpgSources(existing.concat(next));
    state.activeEpgSourceId = next.id;
    return next;
  }

  function applyEpgCache(cache, statusText) {
    const raw = cache && typeof cache === 'object' ? cache : {};
    state.epg = {
      sourceName: clean(raw.sourceName),
      sourceUrl: clean(raw.sourceUrl),
      loadedAt: Number(raw.loadedAt) || 0,
      channelNames: raw.channelNames && typeof raw.channelNames === 'object' ? raw.channelNames : {},
      channelIdsByName: raw.channelIdsByName && typeof raw.channelIdsByName === 'object' ? raw.channelIdsByName : {},
      programsByChannel: raw.programsByChannel && typeof raw.programsByChannel === 'object' ? raw.programsByChannel : {},
      programCount: Number(raw.programCount) || 0,
      status: statusText || (raw.programCount ? ('Loaded ' + raw.programCount + ' program(s).') : 'No XMLTV guide loaded.')
    };
  }

  function clearEpgCache(statusText) {
    applyEpgCache(null, statusText || 'No XMLTV guide loaded.');
    state.settings.epgCache = null;
    state.activeEpgSourceId = '';
  }

  function epgChannelIdsFor(channel, options) {
    const ids = [];
    const profile = channel ? channelProfile(channel) : null;
    const override = clean(profile && profile.epgChannelId);
    if (override && !(options && options.ignoreOverride)) ids.push(override);
    const direct = clean(channel && channel.id);
    if (direct && !ids.includes(direct)) ids.push(direct);
    const display = effectiveChannel(channel);
    const nameKey = normalizeLookupText(display && display.name);
    const named = nameKey && state.epg.channelIdsByName[nameKey];
    if (Array.isArray(named)) {
      named.forEach((id) => {
        if (id && !ids.includes(id)) ids.push(id);
      });
    }
    if (nameKey && ids.length < 2) {
      Object.keys(state.epg.channelIdsByName || {}).forEach((candidateKey) => {
        if (!candidateKey || candidateKey === nameKey || candidateKey.length < 5 || nameKey.length < 5) return;
        if (!candidateKey.includes(nameKey) && !nameKey.includes(candidateKey)) return;
        const fuzzyIds = state.epg.channelIdsByName[candidateKey];
        if (!Array.isArray(fuzzyIds)) return;
        fuzzyIds.forEach((id) => {
          if (id && !ids.includes(id)) ids.push(id);
        });
      });
    }
    return ids;
  }

  function epgProgramsForChannel(channel) {
    const ids = epgChannelIdsFor(channel);
    for (let index = 0; index < ids.length; index += 1) {
      const programs = state.epg.programsByChannel[ids[index]];
      if (Array.isArray(programs) && programs.length) return programs;
    }
    return [];
  }

  function epgChannelScore(channel, id) {
    const epgId = clean(id);
    if (!channel || !epgId) return 0;
    const display = effectiveChannel(channel);
    const names = Array.isArray(state.epg.channelNames && state.epg.channelNames[epgId])
      ? state.epg.channelNames[epgId].map(clean).filter(Boolean)
      : [];
    const programs = Array.isArray(state.epg.programsByChannel && state.epg.programsByChannel[epgId])
      ? state.epg.programsByChannel[epgId]
      : [];
    const channelId = clean(channel.id);
    const displayName = clean(display && display.name);
    const normalizedDisplay = normalizeEpgMatchText(displayName);
    const normalizedId = normalizeEpgMatchText(channelId);
    const candidates = [epgId].concat(names).filter(Boolean);
    let score = programs.length ? Math.min(20, Math.ceil(programs.length / 3)) : -25;
    candidates.forEach((candidate) => {
      const normalizedCandidate = normalizeEpgMatchText(candidate);
      if (!normalizedCandidate) return;
      if (channelId && clean(candidate).toLowerCase() === channelId.toLowerCase()) score += 130;
      if (normalizedId && normalizedCandidate === normalizedId) score += 100;
      if (normalizedDisplay && normalizedCandidate === normalizedDisplay) score += 110;
      if (normalizedDisplay && normalizedCandidate.includes(normalizedDisplay)) score += 72;
      else if (normalizedDisplay && normalizedDisplay.includes(normalizedCandidate)) score += 58;
      score += tokenOverlapScore(displayName, candidate);
    });
    return Math.max(0, Math.min(260, score));
  }

  function epgMatchCandidates(channel, limit) {
    if (!channel || !state.epg.programCount) return [];
    return Object.keys(state.epg.programsByChannel || {})
      .map((id) => ({
        id,
        score: epgChannelScore(channel, id),
        label: epgChannelLabel(id),
        programs: Array.isArray(state.epg.programsByChannel[id]) ? state.epg.programsByChannel[id].length : 0
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || b.programs - a.programs || a.label.localeCompare(b.label))
      .slice(0, Math.max(1, Math.min(20, Math.round(Number(limit) || 6))));
  }

  function bestEpgMatchCandidate(channel) {
    return epgMatchCandidates(channel, 1)[0] || null;
  }

  function autoMatchVisibleEpgChannels() {
    if (!state.epg.programCount) {
      if (els.epgBulkMatchStatus) els.epgBulkMatchStatus.textContent = 'Load XMLTV before auto-matching channels.';
      return;
    }
    const channels = visibleChannels();
    let matched = 0;
    let skipped = 0;
    channels.forEach((channel) => {
      const best = bestEpgMatchCandidate(channel);
      if (!best || best.score < AUTO_EPG_MATCH_MIN_SCORE || !best.programs) {
        skipped += 1;
        return;
      }
      const profile = channelProfile(channel);
      if (profile.epgChannelId === best.id) {
        skipped += 1;
        return;
      }
      updateChannelProfile(channel, {
        epgChannelId: best.id,
        epgVerifiedChannelId: '',
        epgVerifiedAt: 0
      });
      matched += 1;
    });
    saveSettings();
    renderAll();
    const message = matched
      ? 'Auto-matched ' + matched + ' visible channel(s). Skipped ' + skipped + ' with weak/unchanged matches.'
      : 'No visible channels had a strong new EPG match. Weak matches are left for manual review.';
    if (els.epgBulkMatchStatus) els.epgBulkMatchStatus.textContent = message;
    log(message);
  }

  function activeEpgChannelId(channel) {
    const ids = epgChannelIdsFor(channel);
    return clean(ids[0]);
  }

  function isEpgMatchVerified(channel, id) {
    const profile = channel ? channelProfile(channel) : null;
    const activeId = clean(id) || activeEpgChannelId(channel);
    return !!(profile && activeId && profile.epgVerifiedChannelId === activeId && profile.epgVerifiedAt);
  }

  function epgVerificationSummary(channel) {
    const profile = channel ? channelProfile(channel) : null;
    if (!profile || !profile.epgVerifiedChannelId || !profile.epgVerifiedAt) return '-';
    const activeId = activeEpgChannelId(channel);
    const stale = activeId && activeId !== profile.epgVerifiedChannelId;
    return (stale ? 'Verified different match: ' : 'Verified: ')
      + epgChannelLabel(profile.epgVerifiedChannelId)
      + ' at ' + formatDateTime(profile.epgVerifiedAt);
  }

  function epgMatchQuality(channel) {
    if (!state.epg.programCount) {
      return { level: 'none', label: 'No XMLTV loaded', detail: 'Load XMLTV before EPG quality can be measured.' };
    }
    if (!channel) {
      return { level: 'none', label: 'No channel selected', detail: '' };
    }
    const profile = channelProfile(channel);
    const activeId = activeEpgChannelId(channel);
    if (!activeId) {
      const suggestion = bestEpgMatchCandidate(channel);
      return {
        level: suggestion ? 'warn' : 'fail',
        label: suggestion ? 'No active match' : 'No EPG match',
        detail: suggestion ? 'Best suggestion: ' + suggestion.label + ' / score ' + suggestion.score : 'No XMLTV channel looks close enough.'
      };
    }
    const programs = Array.isArray(state.epg.programsByChannel && state.epg.programsByChannel[activeId])
      ? state.epg.programsByChannel[activeId]
      : [];
    const guide = nowNextForChannel(channel);
    const score = epgChannelScore(channel, activeId);
    let level = 'fail';
    if (programs.length && score >= 90 && (guide.current || guide.next)) level = 'good';
    else if (programs.length && score >= 45) level = 'warn';
    const verified = isEpgMatchVerified(channel, activeId);
    const label = verified
      ? 'Verified ' + (level === 'good' ? 'good' : level === 'warn' ? 'weak' : 'bad')
      : profile.epgChannelId
      ? 'Pinned ' + (level === 'good' ? 'good' : level === 'warn' ? 'weak' : 'bad')
      : (level === 'good' ? 'Good auto match' : level === 'warn' ? 'Weak auto match' : 'Bad auto match');
    const parts = [
      epgChannelLabel(activeId),
      'score ' + score,
      programs.length + ' programme' + (programs.length === 1 ? '' : 's')
    ];
    if (guide.current) parts.push('now available');
    else if (guide.next) parts.push('next available');
    else parts.push('no now/next');
    if (verified) parts.push('verified ' + formatDateTime(profile.epgVerifiedAt));
    return { level, label, detail: parts.join(' / '), id: activeId, score, verified };
  }

  function epgCoverageSummary(channel) {
    if (!state.epg.programCount) return '-';
    const ids = epgChannelIdsFor(channel);
    const activeId = clean(ids[0]);
    if (!activeId) return 'No matched XMLTV channel.';
    const programs = Array.isArray(state.epg.programsByChannel && state.epg.programsByChannel[activeId])
      ? state.epg.programsByChannel[activeId]
      : [];
    if (!programs.length) return 'Matched channel has no programmes in the loaded guide window.';
    const guide = nowNextForChannel(channel);
    const first = programs[0];
    const last = programs[programs.length - 1];
    const parts = [
      programs.length + ' programme' + (programs.length === 1 ? '' : 's'),
      formatProgramDate(first.start) + ' ' + formatClock(first.start) + ' to ' + formatProgramDate(last.stop) + ' ' + formatClock(last.stop)
    ];
    if (guide.current) parts.push('Now: ' + guide.current.title);
    else if (guide.next) parts.push('Next: ' + guide.next.title);
    else parts.push('No now/next at current time');
    return parts.join(' / ');
  }

  function nowNextForChannel(channel, now) {
    const time = Number(now) || Date.now();
    const programs = epgProgramsForChannel(channel);
    let current = null;
    let next = null;
    for (let index = 0; index < programs.length; index += 1) {
      const program = programs[index];
      if (!current && program.start <= time && program.stop > time) {
        current = program;
        continue;
      }
      if (!next && program.start > time) {
        next = program;
      }
      if (current && next) break;
    }
    return { current, next };
  }

  function laterTodayForChannel(channel, limit) {
    const count = Math.max(1, Math.min(8, Number(limit) || 4));
    const now = Date.now();
    const today = new Date(now);
    const endOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).getTime();
    return epgProgramsForChannel(channel)
      .filter((program) => program.start > now && program.start <= endOfDay)
      .slice(0, count);
  }

  function programReminderId(channel, program) {
    return [
      channelKey(channel),
      clean(program && program.channel),
      Number(program && program.start) || 0,
      Number(program && program.stop) || 0,
      clean(program && program.title)
    ].join('|');
  }

  function normalizeReminder(reminder) {
    const raw = reminder && typeof reminder === 'object' ? reminder : {};
    const id = clean(raw.id);
    const programTitle = clean(raw.programTitle);
    const channelName = clean(raw.channelName);
    const remindAt = Number(raw.remindAt) || 0;
    const programStart = Number(raw.programStart) || 0;
    if (!id || !programTitle || !channelName || !remindAt || !programStart) return null;
    return {
      id,
      channelKey: clean(raw.channelKey),
      channelName,
      programTitle,
      programStart,
      remindAt,
      firedAt: Math.max(0, Number(raw.firedAt) || 0),
      createdAt: Math.max(0, Number(raw.createdAt) || Date.now())
    };
  }

  function normalizeReminders(reminders) {
    const now = Date.now();
    const map = new Map();
    (Array.isArray(reminders) ? reminders : []).forEach((entry) => {
      const reminder = normalizeReminder(entry);
      if (!reminder || reminder.programStart < now - 60 * 60 * 1000) return;
      map.set(reminder.id, reminder);
    });
    return Array.from(map.values()).sort((a, b) => a.remindAt - b.remindAt || a.programStart - b.programStart);
  }

  function requestNotificationPermission() {
    if (!('Notification' in window)) return Promise.resolve(false);
    if (Notification.permission === 'granted') return Promise.resolve(true);
    if (Notification.permission === 'denied') return Promise.resolve(false);
    return Notification.requestPermission().then((permission) => permission === 'granted').catch(() => false);
  }

  function fireReminder(reminder) {
    const text = reminder.channelName + ': ' + reminder.programTitle + ' starts at ' + formatClock(reminder.programStart);
    requestNotificationPermission().then((allowed) => {
      if (allowed && 'Notification' in window) {
        try {
          new Notification('Vellum IPTV reminder', { body: text });
        } catch (error) {
          Bridge.toast(text);
        }
      } else {
        Bridge.toast(text);
      }
    });
    log('Reminder: ' + text + '.');
    state.epgReminders = state.epgReminders.map((entry) => entry.id === reminder.id ? Object.assign({}, entry, { firedAt: Date.now() }) : entry);
    saveSettings();
    renderReminderStatus();
  }

  function scheduleEpgReminders() {
    state.reminderTimers.forEach((timer) => window.clearTimeout(timer));
    state.reminderTimers.clear();
    const now = Date.now();
    state.epgReminders = normalizeReminders(state.epgReminders);
    state.epgReminders.forEach((reminder) => {
      if (reminder.firedAt) return;
      const delay = reminder.remindAt - now;
      if (delay <= 0) {
        fireReminder(reminder);
        return;
      }
      if (delay > 24 * 60 * 60 * 1000) return;
      state.reminderTimers.set(reminder.id, window.setTimeout(() => fireReminder(reminder), delay));
    });
  }

  function addProgramReminder(channel, program, minutesBefore) {
    if (!channel || !program) return;
    const leadMinutes = Math.max(0, Math.min(240, Number(minutesBefore) || 5));
    const reminder = normalizeReminder({
      id: programReminderId(channel, program),
      channelKey: channelKey(channel),
      channelName: channel.name,
      programTitle: program.title,
      programStart: program.start,
      remindAt: Math.max(Date.now(), program.start - leadMinutes * 60 * 1000),
      createdAt: Date.now()
    });
    if (!reminder) return;
    state.epgReminders = normalizeReminders(state.epgReminders.filter((entry) => entry.id !== reminder.id).concat(reminder));
    scheduleEpgReminders();
    saveSettings();
    renderReminderStatus();
    log('Reminder set: ' + reminder.channelName + ' - ' + reminder.programTitle + '.');
  }

  function channelForReminder(reminder) {
    const key = clean(reminder && reminder.channelKey);
    if (!key) return null;
    return state.channels.find((channel) => channelKey(channel) === key) || null;
  }

  function loadReminderChannel(reminderId) {
    const reminder = state.epgReminders.find((entry) => entry.id === reminderId);
    const channel = channelForReminder(reminder);
    if (!channel) {
      log('Reminder channel is not loaded in the current source set.', 'warn');
      return;
    }
    state.selectedChannelKey = channelKey(channel);
    renderAll();
    loadChannel(channel).catch((error) => {
      log('Reminder channel load failed: ' + String(error && error.message || 'unknown error'), 'error');
    });
  }

  function removeReminder(reminderId) {
    const id = clean(reminderId);
    if (!id) return;
    state.epgReminders = normalizeReminders(state.epgReminders.filter((entry) => entry.id !== id));
    scheduleEpgReminders();
    saveSettings();
    renderReminderStatus();
    log('Removed programme reminder.');
  }

  function programSearchText(program) {
    if (!program) return '';
    return [
      program.title,
      program.subtitle,
      program.description,
      Array.isArray(program.categories) ? program.categories.join(' ') : ''
    ].join(' ').toLowerCase();
  }

  async function loadSettings() {
    const saved = await Bridge.storage.get(STORAGE_KEY);
    if (saved && typeof saved === 'object') {
      state.settings = Object.assign(state.settings, saved);
    }
    state.customSources = Array.isArray(state.settings.customSources) ? state.settings.customSources : [];
    state.sourceMappings = state.settings.sourceMappings && typeof state.settings.sourceMappings === 'object' ? state.settings.sourceMappings : {};
    state.favorites = state.settings.favorites && typeof state.settings.favorites === 'object' ? state.settings.favorites : {};
    state.epgReminders = normalizeReminders(state.settings.epgReminders);
    state.channelProfiles = state.settings.channelProfiles && typeof state.settings.channelProfiles === 'object' ? state.settings.channelProfiles : {};
    state.recent = Array.isArray(state.settings.recent) ? state.settings.recent : [];
    state.cache = state.settings.cache && typeof state.settings.cache === 'object' ? state.settings.cache : {};
    applyEpgCache(state.settings.epgCache, state.settings.epgCache ? 'Using cached XMLTV guide.' : 'No XMLTV guide loaded.');
    state.epgSources = normalizeEpgSources(state.settings.epgSources);
    state.activeEpgSourceId = clean(state.settings.activeEpgSourceId);
    if (state.settings.epgCache && !state.epgSources.length) {
      upsertEpgSourceFromCache(state.settings.epgCache, state.settings.epgName, state.settings.epgUrl);
    }
    if (state.activeEpgSourceId && !state.epgSources.some((source) => source.id === state.activeEpgSourceId)) {
      state.activeEpgSourceId = '';
    }
    state.settings.epgUrl = clean(state.settings.epgUrl);
    state.settings.epgName = clean(state.settings.epgName);
    state.settings.epgView = state.settings.epgView === 'guide' ? 'guide' : 'channels';
    state.settings.epgScope = ['all', 'now', 'soon', 'favorites'].includes(state.settings.epgScope) ? state.settings.epgScope : 'all';
    state.settings.epgReviewFilter = ['problems', 'unmatched', 'weak', 'verified', 'all'].includes(state.settings.epgReviewFilter) ? state.settings.epgReviewFilter : 'problems';
    state.settings.favoriteZapper = state.settings.favoriteZapper === true;
    state.settings.qualitySort = state.settings.qualitySort !== false;
    state.settings.autoHideDead = state.settings.autoHideDead !== false;
    state.settings.autoHideFailureCount = Math.max(1, Math.min(20, Math.round(Number(state.settings.autoHideFailureCount) || 3)));
    state.settings.profileFilter = clean(state.settings.profileFilter);
    state.settings.wideLayout = state.settings.wideLayout !== false;
    state.settings.idleWorkspace = state.settings.idleWorkspace !== false;
    if (state.settings.sidePanelModeVersion !== 2) {
      state.settings.showSourcePanel = false;
      state.settings.showDetailsPanel = false;
      state.settings.sidePanelModeVersion = 2;
    } else {
      state.settings.showSourcePanel = state.settings.showSourcePanel === true;
      state.settings.showDetailsPanel = state.settings.showDetailsPanel === true;
    }
    state.settings.showDiagnostics = state.settings.showDiagnostics !== false;
    state.settings.playbackCompatibility = normalizePlaybackCompatibility(state.settings.playbackCompatibility);
    state.sources = SourceStore.normalizeSources(state.customSources);
    state.enabledSourceIds = normalizedEnabledSourceIds(state.settings.enabledSourceIds);
    state.sourceId = clean(state.settings.sourceId) || SourceStore.DEFAULT_SOURCE_ID;
    const legacyMigration = LEGACY_SOURCE_MIGRATIONS[state.sourceId];
    if (legacyMigration) {
      state.sourceId = legacyMigration.sourceId;
      if (legacyMigration.category && !clean(state.settings.category)) {
        state.settings.category = legacyMigration.category;
      }
    }
    if (!sourceExists(state.sourceId)) state.sourceId = SourceStore.DEFAULT_SOURCE_ID;
    if (clean(state.settings.selectedCountry) && !clean(state.settings.category)) {
      state.settings.category = clean(state.settings.selectedCountry);
    }
    state.settings.selectedCountry = '';
  }

  function saveSettings() {
    state.settings.sourceId = state.sourceId;
    state.settings.enabledSourceIds = normalizedEnabledSourceIds(state.enabledSourceIds);
    state.settings.sourceMappings = Object.assign({}, state.sourceMappings);
    state.settings.selectedCountry = '';
    state.settings.search = els.searchInput ? els.searchInput.value : '';
    state.settings.category = els.categorySelect ? els.categorySelect.value : '';
    state.settings.language = els.languageSelect ? els.languageSelect.value : '';
    state.settings.profileFilter = els.profileFilterSelect ? clean(els.profileFilterSelect.value) : clean(state.settings.profileFilter);
    state.settings.favoritesOnly = !!(els.favoritesOnlyInput && els.favoritesOnlyInput.checked);
    state.settings.favoriteZapper = !!(els.favoriteZapperInput && els.favoriteZapperInput.checked);
    state.settings.showHidden = !!(els.showHiddenInput && els.showHiddenInput.checked);
    state.settings.qualitySort = els.qualitySortInput ? !!els.qualitySortInput.checked : state.settings.qualitySort !== false;
    state.settings.autoHideDead = els.autoHideDeadInput ? !!els.autoHideDeadInput.checked : state.settings.autoHideDead !== false;
    state.settings.autoHideFailureCount = Math.max(1, Math.min(20, Math.round(Number(els.autoHideFailureCountInput && els.autoHideFailureCountInput.value) || state.settings.autoHideFailureCount || 3)));
    state.settings.focusMode = !!state.settings.focusMode;
    state.settings.sidePanelModeVersion = 2;
    state.settings.wideLayout = els.wideLayoutInput ? !!els.wideLayoutInput.checked : state.settings.wideLayout !== false;
    state.settings.idleWorkspace = els.idleWorkspaceInput ? !!els.idleWorkspaceInput.checked : state.settings.idleWorkspace !== false;
    state.settings.showSourcePanel = els.showSourcePanelInput ? !!els.showSourcePanelInput.checked : state.settings.showSourcePanel === true;
    state.settings.showDetailsPanel = els.showDetailsPanelInput ? !!els.showDetailsPanelInput.checked : state.settings.showDetailsPanel === true;
    state.settings.showDiagnostics = els.showDiagnosticsInput ? !!els.showDiagnosticsInput.checked : state.settings.showDiagnostics !== false;
    state.settings.allowPictureInPicture = !!(els.allowPiPInput && els.allowPiPInput.checked);
    state.settings.customSources = state.customSources.slice();
    state.settings.favorites = Object.assign({}, state.favorites);
    state.settings.epgReminders = normalizeReminders(state.epgReminders);
    state.settings.channelProfiles = Object.assign({}, state.channelProfiles);
    state.settings.playbackCompatibility = normalizePlaybackCompatibility(state.settings.playbackCompatibility);
    state.settings.recent = state.recent.slice(0, MAX_RECENTS);
    state.settings.cache = Object.keys(state.cache || {}).reduce((result, sourceId) => {
      const entry = state.cache[sourceId];
      if (!entry || entry.kind === 'xc') return result;
      result[sourceId] = entry;
      return result;
    }, {});
    state.settings.epgUrl = els.epgSourceUrlInput ? clean(els.epgSourceUrlInput.value) : clean(state.settings.epgUrl);
    state.settings.epgName = els.epgSourceNameInput ? clean(els.epgSourceNameInput.value) : clean(state.settings.epgName);
    state.settings.epgView = state.settings.epgView === 'guide' ? 'guide' : 'channels';
    state.settings.epgScope = els.guideScopeSelect ? clean(els.guideScopeSelect.value) || 'all' : clean(state.settings.epgScope) || 'all';
    state.settings.epgReviewFilter = els.epgReviewFilterSelect ? clean(els.epgReviewFilterSelect.value) || 'problems' : clean(state.settings.epgReviewFilter) || 'problems';
    state.settings.epgCache = state.epg.programCount ? {
      sourceName: state.epg.sourceName,
      sourceUrl: state.epg.sourceUrl,
      loadedAt: state.epg.loadedAt,
      channelNames: state.epg.channelNames,
      channelIdsByName: state.epg.channelIdsByName,
      programsByChannel: state.epg.programsByChannel,
      programCount: state.epg.programCount
    } : null;
    state.settings.epgSources = normalizeEpgSources(state.epgSources);
    state.settings.activeEpgSourceId = clean(state.activeEpgSourceId);
    const video = els.video;
    if (video) {
      state.settings.volume = Math.max(0, Math.min(1, Number(video.volume) || 0));
      state.settings.muted = !!video.muted;
    }
    Bridge.storage.set(STORAGE_KEY, Object.assign({}, state.settings));
  }

  function renderSources() {
    if (!els.sourceSelect) return;
    els.sourceSelect.innerHTML = '';
    [sourceById(MERGED_SOURCE_ID), sourceById(CURATED_SOURCE_ID)].forEach((source) => {
      const option = document.createElement('option');
      option.value = source.id;
      option.textContent = source.name;
      if (source.id === state.sourceId) option.selected = true;
      els.sourceSelect.appendChild(option);
    });
    state.sources.forEach((source) => {
      const option = document.createElement('option');
      option.value = source.id;
      option.textContent = source.name;
      if (source.id === state.sourceId) option.selected = true;
      els.sourceSelect.appendChild(option);
    });
    const current = selectedSource();
    if (els.removeSourceBtn) els.removeSourceBtn.disabled = !current || current.readonly || isVirtualSource(current);
    renderSourceManager();
    renderSourceStatus();
  }

  function renderSourceManager() {
    if (els.sourceManagerList) {
      els.sourceManagerList.innerHTML = '';
      const enabled = new Set(normalizedEnabledSourceIds(state.enabledSourceIds));
      state.sources.forEach((source) => {
        const row = document.createElement('label');
        row.className = 'source-manager-row';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = enabled.has(source.id);
        input.dataset.sourceId = source.id;
        const body = document.createElement('span');
        body.className = 'source-manager-body';
        const name = document.createElement('strong');
        name.textContent = source.name;
        const meta = document.createElement('span');
        meta.textContent = (sourceIsXc(source) ? 'XC API' : source.inlineText ? 'Imported' : source.readonly ? 'Built in' : 'Custom URL')
          + ' / ' + (source.groupMode === 'country' ? 'country groups' : 'category groups');
        body.appendChild(name);
        body.appendChild(meta);
        row.appendChild(input);
        row.appendChild(body);
        els.sourceManagerList.appendChild(row);
      });
    }
    const source = selectedSource();
    const mappingTarget = source && !isVirtualSource(source) ? source : null;
    if (els.sourceMappingTitle) {
      els.sourceMappingTitle.textContent = mappingTarget
        ? ('Mapping: ' + mappingTarget.name)
        : 'Mapping: select an individual source';
    }
    const mapping = mappingTarget ? sourceMapping(mappingTarget) : { countryMapText: '', categoryMapText: '' };
    if (els.countryMapInput) {
      els.countryMapInput.disabled = !mappingTarget;
      els.countryMapInput.value = mapping.countryMapText;
    }
    if (els.categoryMapInput) {
      els.categoryMapInput.disabled = !mappingTarget;
      els.categoryMapInput.value = mapping.categoryMapText;
    }
    if (els.saveSourceMappingBtn) els.saveSourceMappingBtn.disabled = !mappingTarget;
  }

  function renderSourceStatus() {
    const source = selectedSource();
    const cacheEntry = source && state.cache[source.id];
    let cacheText = 'Not loaded';
    let updatedText = '-';
    if (source && source.id === MERGED_SOURCE_ID) {
      const sources = mergeSources();
      cacheText = sources.length + ' selected source(s), merged';
      updatedText = '-';
    } else if (source && source.id === CURATED_SOURCE_ID) {
      const sources = mergeSources();
      cacheText = sources.length + ' selected source(s), working only';
      updatedText = '-';
    } else if (source && source.inlineText) {
      cacheText = 'Imported local M3U';
      updatedText = formatDateTime(source.importedAt);
    } else if (sourceIsXc(source) && cacheEntry && Array.isArray(cacheEntry.channels)) {
      cacheText = 'XC API, ' + cacheEntry.channels.length + ' channel(s)';
      updatedText = formatDateTime(cacheEntry.loadedAt);
    } else if (cacheEntry && cacheEntry.loadedAt) {
      const ageMs = Date.now() - Number(cacheEntry.loadedAt || 0);
      cacheText = ageMs < CACHE_TTL_MS ? 'Cached, fresh' : 'Cached, stale';
      updatedText = formatDateTime(cacheEntry.loadedAt);
    }
    if (els.sourceCacheStatus) els.sourceCacheStatus.textContent = cacheText;
    if (els.sourceUpdatedStatus) els.sourceUpdatedStatus.textContent = updatedText;
    if (els.clearSourceCacheBtn) els.clearSourceCacheBtn.disabled = !source || isVirtualSource(source) || source.inlineText || !cacheEntry;
    if (els.sourceHint && source) {
      const qualityHint = source.qualityHint === 'curated'
        ? 'This source is curated and should usually have fewer dead entries.'
        : source.qualityHint === 'large-community'
          ? 'This is a large community playlist; many channels may be offline, geo-blocked, CORS-blocked, or unsupported.'
          : source.qualityHint === 'merged'
            ? 'Merged mode loads every checked source below and deduplicates channels locally.'
            : source.qualityHint === 'curated-local'
              ? 'Curated mode shows only channels you have marked as working or that passed stream tests.'
              : 'Video availability depends on the remote stream host.';
      els.sourceHint.textContent = isVirtualSource(source)
        ? (qualityHint + ' Video bytes still load directly from channel URLs.')
        : sourceIsXc(source)
        ? ('XC-compatible live TV source at ' + source.serverUrl + '. Account metadata is fetched directly from the provider; video streams play directly from the provider.'
          + (cacheEntry && cacheEntry.xcAccount && cacheEntry.xcAccount.expiresAt
            ? ' Account expires ' + formatDateTime(cacheEntry.xcAccount.expiresAt) + '.'
            : ''))
        : source.inlineText
        ? ('Imported from ' + (source.importedFileName || 'local M3U') + '. Use the filter row below for country/category and language.')
        : ('Playlist URL: ' + source.url + '. ' + qualityHint + ' Use the filter row below for country/category and language. Streams play directly in the browser.');
    }
  }

  function normalizeChannels(channels, source) {
    const seen = new Set();
    const mapping = sourceMapping(source);
    const countryMap = parseMappingText(mapping.countryMapText);
    const categoryMap = parseMappingText(mapping.categoryMapText);
    return (Array.isArray(channels) ? channels : []).map((channel) => {
      const copy = Object.assign({}, channel);
      copy.sourceId = source.id;
      copy.sourceName = source.name;
      copy.country = mapWithParsed(clean(copy.country) || 'Unknown', countryMap) || 'Unknown';
      copy.name = clean(copy.name) || 'Unnamed channel';
      copy.url = clean(copy.url);
      copy.categories = (Array.isArray(copy.categories) ? copy.categories : [])
        .map((value) => mapWithParsed(value, categoryMap))
        .filter(Boolean);
      copy.category = copy.categories.length
        ? copy.categories.join(', ')
        : mapWithParsed(clean(copy.category), categoryMap);
      return copy;
    }).filter((channel) => {
      if (!channel.url) return false;
      const key = channelKey(channel);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  function channelDedupeKey(channel) {
    const group = channelGroupKey(channel);
    if (group) return group;
    const url = clean(channel && channel.url).toLowerCase().replace(/#.*$/, '');
    if (url) return 'url:' + url;
    return 'name:' + [clean(channel && channel.name).toLowerCase(), clean(channel && channel.country).toUpperCase()].join('|');
  }

  function channelGroupKey(channel) {
    const id = clean(channel && channel.id);
    const normalizedId = normalizeLookupText(id);
    if (normalizedId && !/^channel\d+$/.test(normalizedId)) return 'id:' + normalizedId;
    const name = normalizeLookupText(channel && channel.name);
    if (!name) return '';
    return 'name:' + name + '|' + clean(channel && channel.country).toUpperCase();
  }

  function channelAlternativeKey(channel) {
    return [
      clean(channel && channel.url).toLowerCase(),
      clean(channel && channel.sourceId),
      clean(channel && channel.sourceName)
    ].join('|');
  }

  function channelAlternative(channel) {
    return {
      key: channelAlternativeKey(channel),
      id: channel && channel.id || '',
      name: channel && channel.name || '',
      url: channel && channel.url || '',
      logo: channel && channel.logo || '',
      country: channel && channel.country || '',
      category: channel && channel.category || '',
      categories: Array.isArray(channel && channel.categories) ? channel.categories.slice() : [],
      language: channel && channel.language || '',
      languages: Array.isArray(channel && channel.languages) ? channel.languages.slice() : [],
      sourceId: channel && channel.sourceId || '',
      sourceName: channel && channel.sourceName || '',
      xcStreamId: channel && channel.xcStreamId || '',
      xcOutputFormat: channel && channel.xcOutputFormat || '',
      xcServerUrl: channel && channel.xcServerUrl || '',
      xcSecureServerUrl: channel && channel.xcSecureServerUrl || ''
    };
  }

  function addChannelAlternative(target, channel) {
    if (!target || !channel || !channel.url) return;
    const alternatives = Array.isArray(target.alternatives) ? target.alternatives : [];
    if (Array.isArray(channel.alternatives) && channel.alternatives.length) {
      channel.alternatives.forEach((alternative) => {
        addChannelAlternative(target, channelFromAlternative(channel, alternative));
      });
      return;
    }
    const next = channelAlternative(channel);
    if (!next.key || alternatives.some((entry) => entry.key === next.key || clean(entry.url).toLowerCase() === clean(next.url).toLowerCase())) {
      target.alternatives = alternatives;
      return;
    }
    alternatives.push(next);
    target.alternatives = alternatives;
  }

  function mergeChannelSets(channels) {
    const map = new Map();
    (Array.isArray(channels) ? channels : []).forEach((channel) => {
      const key = channelDedupeKey(channel);
      if (!key) return;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, Object.assign({}, channel, {
          sourceIds: [channel.sourceId].filter(Boolean),
          sourceNames: [channel.sourceName].filter(Boolean),
          alternatives: [channelAlternative(channel)]
        }));
        return;
      }
      addChannelAlternative(existing, channel);
      if (channel.logo && !existing.logo) existing.logo = channel.logo;
      if (channel.sourceId && !existing.sourceIds.includes(channel.sourceId)) existing.sourceIds.push(channel.sourceId);
      if (channel.sourceName && !existing.sourceNames.includes(channel.sourceName)) existing.sourceNames.push(channel.sourceName);
      existing.sourceName = existing.sourceNames.join(' + ');
      existing.categories = Array.from(new Set([].concat(existing.categories || [], channel.categories || []).filter(Boolean)));
      existing.category = existing.categories.join(', ');
      existing.languages = Array.from(new Set([].concat(existing.languages || [], channel.languages || []).filter(Boolean)));
      existing.language = existing.languages.join(', ');
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  function channelIsLocallyWorking(channel) {
    const profile = storedChannelProfile(channel);
    return !!(profile && !profile.dead && (profile.working || profile.lastWorkedAt));
  }

  function channelFromAlternative(baseChannel, alternative) {
    const alt = alternative || {};
    return Object.assign({}, baseChannel || {}, {
      id: alt.id || baseChannel.id,
      name: alt.name || baseChannel.name,
      url: alt.url || baseChannel.url,
      logo: alt.logo || baseChannel.logo,
      sourceId: alt.sourceId || baseChannel.sourceId,
      sourceName: alt.sourceName || baseChannel.sourceName,
      country: alt.country || baseChannel.country,
      category: alt.category || baseChannel.category,
      categories: Array.isArray(alt.categories) && alt.categories.length ? alt.categories : baseChannel.categories,
      language: alt.language || baseChannel.language,
      languages: Array.isArray(alt.languages) && alt.languages.length ? alt.languages : baseChannel.languages,
      xcStreamId: alt.xcStreamId || baseChannel.xcStreamId || '',
      xcOutputFormat: alt.xcOutputFormat || baseChannel.xcOutputFormat || '',
      xcServerUrl: alt.xcServerUrl || baseChannel.xcServerUrl || '',
      xcSecureServerUrl: alt.xcSecureServerUrl || baseChannel.xcSecureServerUrl || '',
      alternatives: Array.isArray(baseChannel.alternatives) ? baseChannel.alternatives : [channelAlternative(baseChannel)]
    });
  }

  function alternativeScore(baseChannel, alternative) {
    const channel = channelFromAlternative(baseChannel, alternative);
    const profile = channelProfile(channel);
    let score = Math.max(0, Math.min(100, Number(profile.healthScore) || 0));
    if (profile.working || profile.lastWorkedAt) score += 100;
    if (profile.dead) score -= 300;
    if (profile.lastFailureAt) score -= Math.min(90, (profile.failureCount || 0) * 25);
    if (clean(channel.url) === clean(channelProfile(baseChannel).preferredAlternativeUrl)) score += 500;
    return score;
  }

  function orderedChannelAlternatives(channel) {
    const alternatives = Array.isArray(channel && channel.alternatives) && channel.alternatives.length
      ? channel.alternatives.slice()
      : [channelAlternative(channel)];
    return alternatives
      .filter((entry) => clean(entry && entry.url))
      .sort((a, b) => alternativeScore(channel, b) - alternativeScore(channel, a));
  }

  function preferredPlaybackChannel(channel) {
    const alternatives = orderedChannelAlternatives(channel);
    return channelFromAlternative(channel, alternatives[0] || channelAlternative(channel));
  }

  function xcSourceForChannel(channel) {
    return state.sources.find((entry) =>
      entry && entry.id === channel.sourceId && sourceIsXc(entry)
    ) || null;
  }

  function guessedSecureXcServerUrl(channel, source) {
    const cachedAccount = state.cache[source.id] && state.cache[source.id].xcAccount;
    const advertised = clean(
      channel && channel.xcSecureServerUrl
      || cachedAccount && cachedAccount.secureServerUrl
    );
    if (advertised) return advertised;

    const configured = clean(channel && channel.xcServerUrl || source.serverUrl);
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:') return parsed.toString().replace(/\/+$/, '');
      if (parsed.protocol !== 'http:') return '';
      parsed.protocol = 'https:';
      return parsed.toString().replace(/\/+$/, '');
    } catch (_error) {
      return '';
    }
  }

  function secureXcAlternative(channel, triedUrls) {
    const tried = new Set((Array.isArray(triedUrls) ? triedUrls : [])
      .map((url) => clean(url).toLowerCase())
      .filter(Boolean));
    if (!isMixedContentPlaybackUrl(channel && channel.url)) return null;
    const streamId = clean(channel && channel.xcStreamId);
    const source = xcSourceForChannel(channel || {});
    const secureServerUrl = source ? guessedSecureXcServerUrl(channel, source) : '';
    if (!streamId || !source || !secureServerUrl || !XcApi || typeof XcApi.streamUrl !== 'function') return null;
    const format = isHlsUrl(channel.url) ? 'm3u8' : 'ts';
    const secureSource = Object.assign({}, source, { serverUrl: secureServerUrl });
    const secureUrl = XcApi.streamUrl(secureSource, streamId, format);
    if (!secureUrl || tried.has(clean(secureUrl).toLowerCase())) return null;
    return channelAlternative(Object.assign({}, channel, {
      url: secureUrl,
      sourceName: clean(source.name) + ' (HTTPS)',
      xcOutputFormat: format,
      xcServerUrl: secureServerUrl,
      xcSecureServerUrl: secureServerUrl
    }));
  }

  function preferSecureXcPlaybackChannel(channel, triedUrls) {
    const secureAlternative = secureXcAlternative(channel, triedUrls);
    return secureAlternative
      ? channelFromAlternative(channel, secureAlternative)
      : channel;
  }

  function xcHttpsUnavailableMessage(channel) {
    const source = xcSourceForChannel(channel || {});
    if (
      window.location.protocol === 'https:'
      && source
      && /^http:\/\//i.test(clean(source.serverUrl))
    ) {
      return 'The XC provider has no working HTTPS stream. Its direct HTTP stream was also blocked or unavailable; allow insecure content for this VellumOS site, or use a relay/local helper.';
    }
    return '';
  }

  function nextFallbackAlternative(channel, triedUrls) {
    const tried = new Set((Array.isArray(triedUrls) ? triedUrls : []).map((url) => clean(url).toLowerCase()).filter(Boolean));
    const streamId = clean(channel && channel.xcStreamId);
    const source = xcSourceForChannel(channel || {});
    if (streamId && source && XcApi && typeof XcApi.streamUrl === 'function') {
      const secureAlternative = secureXcAlternative(channel, triedUrls);
      if (secureAlternative) return secureAlternative;
      const fallbackFormat = isHlsUrl(channel.url) ? 'ts' : 'm3u8';
      const playbackServerUrl = clean(channel && channel.xcServerUrl) || clean(source.serverUrl);
      const playbackSource = Object.assign({}, source, { serverUrl: playbackServerUrl });
      const fallbackUrl = XcApi.streamUrl(playbackSource, streamId, fallbackFormat);
      if (fallbackUrl && !tried.has(clean(fallbackUrl).toLowerCase())) {
        return channelAlternative(Object.assign({}, channel, {
          url: fallbackUrl,
          sourceName: clean(source.name) + (fallbackFormat === 'ts' ? ' (MPEG-TS)' : ' (HLS)'),
          xcOutputFormat: fallbackFormat,
          xcServerUrl: playbackServerUrl
        }));
      }
    }

    return orderedChannelAlternatives(channel)
      .find((alternative) => !tried.has(clean(alternative.url).toLowerCase())) || null;
  }

  async function readXcHttpResponse(response, resource, label) {
    const responseLabel = clean(label) || 'XC response';
    const status = Math.max(0, Number(response && response.status) || 0);
    let body = '';
    try {
      body = await response.text();
    } catch (_error) {
      throw new Error(responseLabel + ' could not be read' + (status ? ' (HTTP ' + status + ')' : '') + '.');
    }
    if (!response.ok) {
      let detail = '';
      let failureCode = '';
      try {
        const failure = JSON.parse(String(body || '').replace(/^\uFEFF/, ''));
        detail = clean(failure && (failure.error || failure.message));
        failureCode = clean(failure && failure.code);
      } catch (_error) {
        detail = '';
      }
      if (!detail && !clean(body)) {
        detail = responseLabel + ' was empty. The server may have restarted or closed the request early.';
      }
      if (detail && failureCode) detail += ' (' + failureCode + ')';
      throw new Error(detail || (responseLabel + ' returned HTTP ' + (status || 'error') + '.'));
    }
    if (resource === 'xmltv') {
      if (!clean(body)) {
        throw new Error(responseLabel + ' returned an empty XMLTV response' + (status ? ' (HTTP ' + status + ')' : '') + '.');
      }
      return body;
    }
    return XcApi.parseJsonText(body, responseLabel, status);
  }

  function isXcBridgePolicyError(error) {
    const message = clean(error && error.message).toUpperCase();
    return message.includes('PERMISSION_DENIED')
      || message.includes('ROOM_POLICY_BLOCKED')
      || message.includes('XC_REQUEST_APP_DENIED');
  }

  async function directXcRequest(source, options) {
    const request = options || {};
    const resource = request.resource === 'xmltv' ? 'xmltv' : 'api';
    const url = resource === 'xmltv'
      ? XcApi.xmltvUrl(source)
      : XcApi.playerApiUrl(source, request.action, {
        category_id: request.categoryId,
        stream_id: request.streamId,
        limit: request.limit
      });
    if (!url) throw new Error('XC source settings are incomplete.');
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        cache: 'no-store',
        headers: {
          Accept: resource === 'xmltv'
            ? 'application/xml, text/xml, */*'
            : 'application/json, text/plain, */*'
        }
      });
      return await readXcHttpResponse(response, resource, 'XC provider response');
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function requestXcResource(source, options) {
    if (!XcApi || typeof XcApi.normalizeConfig !== 'function') {
      throw new Error('XC API adapter is unavailable.');
    }
    const config = XcApi.normalizeConfig(source);
    if (!config) throw new Error('XC server, username, and password are required.');
    const request = options || {};
    return directXcRequest(config, request);
  }

  async function authenticateXcSource(source) {
    const payload = await requestXcResource(source, { resource: 'api' });
    if (!XcApi.isAuthenticated(payload)) {
      throw new Error(XcApi.authenticationError(payload));
    }
    return payload;
  }

  async function loadChannelsForXc(source, forceRefresh) {
    const cacheEntry = state.cache[source.id];
    const cacheFresh = cacheEntry
      && cacheEntry.kind === 'xc'
      && Array.isArray(cacheEntry.channels)
      && !forceRefresh
      && Date.now() - Number(cacheEntry.loadedAt || 0) < CACHE_TTL_MS;
    if (cacheFresh) {
      log('Using cached XC channel list for ' + source.name + '.');
      return mergeChannelSets(normalizeChannels(cacheEntry.channels, source));
    }
    const ownsActivity = !xcActivity.active;
    const activityToken = ownsActivity
      ? beginXcActivity('Loading XC channels', 'Checking the saved account.')
      : xcActivity.token;
    try {
      updateXcActivity('Checking the XC account directly from the provider.', 'loading');
      const authPayload = await authenticateXcSource(source);
      updateXcActivity('Loading live categories and channels.', 'loading');
      const results = await Promise.allSettled([
        requestXcResource(source, { resource: 'api', action: 'get_live_categories' }),
        requestXcResource(source, { resource: 'api', action: 'get_live_streams' })
      ]);
      if (results[1].status !== 'fulfilled') throw results[1].reason;
      const categoryPayload = results[0].status === 'fulfilled' ? results[0].value : [];
      if (results[0].status !== 'fulfilled') {
        log('XC categories could not be loaded; channels will use fallback categories.', 'warn');
      }
      updateXcActivity('Preparing the received channel list.', 'loading');
      const channels = XcApi.channelsFromLiveStreams(results[1].value, categoryPayload, source, authPayload);
      if (!channels.length) throw new Error('XC account returned no live channels.');
      const normalized = mergeChannelSets(normalizeChannels(channels, source));
      const xcAccount = XcApi.accountSummary(authPayload);
      xcAccount.secureServerUrl = typeof XcApi.secureServerUrl === 'function'
        ? XcApi.secureServerUrl(source, authPayload)
        : '';
      state.cache[source.id] = {
        kind: 'xc',
        channels: normalized,
        xcAccount,
        loadedAt: Date.now()
      };
      log('Loaded ' + normalized.length + ' live channel(s) from XC API.');
      return normalized;
    } finally {
      if (ownsActivity) endXcActivity(activityToken);
    }
  }

  async function loadSourceText(source, forceRefresh) {
    if (source.inlineText) {
      log('Loaded imported playlist ' + source.name + '.');
      return String(source.inlineText || '');
    }
    const cacheEntry = state.cache[source.id];
    const cacheFresh = cacheEntry && !forceRefresh && Date.now() - Number(cacheEntry.loadedAt || 0) < CACHE_TTL_MS;
    if (cacheFresh) {
      log('Using cached playlist for ' + source.name + '.');
      return String(cacheEntry.text || '');
    }
    const text = await fetchText(source.url);
    state.cache[source.id] = {
      text,
      loadedAt: Date.now()
    };
    log('Loaded playlist from ' + source.url + '.');
    return text;
  }

  async function loadChannelsForSource(source, forceRefresh) {
    if (sourceIsXc(source)) return loadChannelsForXc(source, forceRefresh);
    const text = await loadSourceText(source, forceRefresh);
    await yieldToBrowser();
    const parsed = Parser.parseM3u(text, { source });
    await yieldToBrowser();
    return mergeChannelSets(normalizeChannels(parsed, source));
  }

  async function fetchText(url) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        cache: 'no-cache'
      });
      if (!response.ok) throw new Error('HTTP ' + response.status + ' while loading ' + url);
      return await response.text();
    } finally {
      window.clearTimeout(timer);
    }
  }

  function extractOpenDialogFile(response, fallbackName) {
    const directText = response && (response.text || response.content || response.fileContent || response.value);
    const directName = response && (response.name || response.filename || response.fileName || response.path);
    if (directText) {
      return {
        text: String(directText || ''),
        name: clean(String(directName || '').split(/[\\/]/).pop()) || fallbackName || 'Imported file'
      };
    }
    const files = response && Array.isArray(response.files) ? response.files : [];
    const first = files[0] || null;
    if (first) {
      return {
        text: String(first.text || first.content || first.fileContent || first.value || ''),
        name: clean(String(first.name || first.filename || first.fileName || first.path || '').split(/[\\/]/).pop()) || fallbackName || 'Imported file'
      };
    }
    return null;
  }

  function summarizeImportChannels(channels) {
    const countries = new Map();
    const categories = new Map();
    const groups = new Map();
    const existingGroups = new Set(state.channels.map(channelGroupKey).filter(Boolean));
    let existingOverlap = 0;
    (Array.isArray(channels) ? channels : []).forEach((channel) => {
      const country = clean(channel.country) || 'Unknown';
      countries.set(country, (countries.get(country) || 0) + 1);
      (Array.isArray(channel.categories) && channel.categories.length ? channel.categories : [clean(channel.category) || 'Uncategorized']).forEach((category) => {
        if (category) categories.set(category, (categories.get(category) || 0) + 1);
      });
      const groupKey = channelGroupKey(channel) || channelDedupeKey(channel);
      if (groupKey) {
        const group = groups.get(groupKey) || { count: 0, name: channel.name, country: channel.country };
        group.count += 1;
        groups.set(groupKey, group);
        if (existingGroups.has(groupKey)) existingOverlap += 1;
      }
    });
    const duplicateGroups = Array.from(groups.values()).filter((entry) => entry.count > 1);
    function topEntries(map) {
      return Array.from(map.entries())
        .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
        .slice(0, 6)
        .map(([name, count]) => name + ' (' + count + ')');
    }
    return {
      total: channels.length,
      countries: topEntries(countries),
      categories: topEntries(categories),
      duplicateGroups,
      existingOverlap
    };
  }

  function showImportPreview(text, fileName, preferredName) {
    const playlist = String(text || '');
    if (!playlist.trim()) {
      log('Imported file was empty.', 'warn');
      return false;
    }
    const displayName = clean(preferredName || fileName || 'Imported M3U').replace(/\.(m3u8?|txt)$/i, '') || 'Imported M3U';
    const parsed = Parser.parseM3u(playlist, {
      source: {
        id: 'import-preview',
        name: displayName
      }
    });
    if (!parsed.length) {
      log('Imported file did not contain valid M3U channels.', 'warn');
      return false;
    }
    state.pendingImportPreview = {
      text: playlist,
      fileName: fileName || displayName,
      displayName,
      channels: parsed,
      summary: summarizeImportChannels(parsed)
    };
    renderImportPreview();
    log('Previewing ' + parsed.length + ' channel(s) from ' + displayName + '.');
    return true;
  }

  function renderImportPreview() {
    if (!els.importPreviewPanel) return;
    const preview = state.pendingImportPreview;
    els.importPreviewPanel.classList.toggle('hidden', !preview);
    if (!preview) return;
    const summary = preview.summary || summarizeImportChannels(preview.channels || []);
    if (els.importPreviewSummary) {
      els.importPreviewSummary.textContent = preview.displayName + ': ' + summary.total + ' channel(s), '
        + summary.duplicateGroups.length + ' duplicate group(s)'
        + (summary.existingOverlap ? ', ' + summary.existingOverlap + ' overlap existing channels' : '');
    }
    if (els.importPreviewDetails) {
      els.importPreviewDetails.innerHTML = '';
      [
        ['Countries', summary.countries.length ? summary.countries.join(', ') : '-'],
        ['Categories', summary.categories.length ? summary.categories.join(', ') : '-'],
        ['Duplicate examples', summary.duplicateGroups.slice(0, 4).map((entry) => entry.name + ' (' + entry.count + ')').join(', ') || '-']
      ].forEach(([label, value]) => {
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        dt.textContent = label;
        dd.textContent = value;
        els.importPreviewDetails.appendChild(dt);
        els.importPreviewDetails.appendChild(dd);
      });
    }
  }

  async function confirmPendingImport() {
    const preview = state.pendingImportPreview;
    if (!preview) return false;
    state.pendingImportPreview = null;
    renderImportPreview();
    return importM3uText(preview.text, preview.fileName, preview.displayName);
  }

  function cancelPendingImport() {
    state.pendingImportPreview = null;
    renderImportPreview();
    log('Cancelled M3U import preview.');
  }

  async function importM3uText(text, fileName, preferredName) {
    const playlist = String(text || '');
    if (!playlist.trim()) {
      log('Imported file was empty.', 'warn');
      return false;
    }
    const parsed = Parser.parseM3u(playlist, {
      source: {
        id: 'import-preview',
        name: preferredName || fileName || 'Imported M3U'
      }
    });
    if (!parsed.length) {
      log('Imported file did not contain valid M3U channels.', 'warn');
      return false;
    }
    const displayName = clean(preferredName || fileName || 'Imported M3U').replace(/\.(m3u8?|txt)$/i, '') || 'Imported M3U';
    const added = SourceStore.addInlineSource(state.customSources, displayName, playlist, fileName || displayName);
    if (!added) {
      log('Could not add imported M3U source.', 'error');
      return false;
    }
    state.customSources = added.customSources;
    state.sources = SourceStore.normalizeSources(state.customSources);
    state.enabledSourceIds = normalizedEnabledSourceIds(state.enabledSourceIds.concat(added.source.id));
    state.sourceId = added.source.id;
    state.settings.category = '';
    if (els.favoritesOnlyInput) els.favoritesOnlyInput.checked = false;
    saveSettings();
    renderSources();
    await loadSource(false);
    log('Imported ' + parsed.length + ' channel(s) from ' + displayName + '.');
    return true;
  }

  function isGeneratedChannelId(id) {
    return /^channel-\d+$/i.test(clean(id));
  }

  function metadataMatchScore(target, metadata) {
    if (!target || !metadata) return 0;
    const targetId = clean(target.id).toLowerCase();
    const metadataId = clean(metadata.id).toLowerCase();
    let score = 0;
    if (targetId && metadataId && !isGeneratedChannelId(targetId) && !isGeneratedChannelId(metadataId) && targetId === metadataId) score += 100;
    const targetName = normalizeLookupText(target.name);
    const metadataName = normalizeLookupText(metadata.name);
    if (targetName && metadataName) {
      if (targetName === metadataName) score += 35;
      else if (targetName.includes(metadataName) || metadataName.includes(targetName)) score += 12;
    }
    const targetCountry = clean(target.country).toUpperCase();
    const metadataCountry = clean(metadata.country).toUpperCase();
    if (targetCountry && metadataCountry && targetCountry === metadataCountry) score += 10;
    if (clean(metadata.logo)) score += 2;
    return score;
  }

  function findMetadataTarget(metadata) {
    let best = null;
    let bestScore = 0;
    state.channels.forEach((channel) => {
      const score = metadataMatchScore(channel, metadata);
      if (score > bestScore) {
        best = channel;
        bestScore = score;
      }
    });
    return bestScore >= 35 ? best : null;
  }

  function applyMetadataChannel(target, metadata, sourceName, importedAt) {
    const categories = Array.isArray(metadata.categories) ? metadata.categories.map(clean).filter(Boolean) : [];
    const languages = Array.isArray(metadata.languages) ? metadata.languages.map(clean).filter(Boolean) : [];
    const patch = {
      metadataSourceName: sourceName,
      metadataImportedAt: importedAt
    };
    if (clean(metadata.name)) patch.metadataName = clean(metadata.name);
    if (clean(metadata.logo)) patch.metadataLogo = clean(metadata.logo);
    if (clean(metadata.country) && clean(metadata.country) !== 'Unknown') patch.metadataCountry = clean(metadata.country);
    if (categories.length) {
      patch.metadataCategories = categories;
      patch.metadataCategory = categories.join(', ');
    } else if (clean(metadata.category)) {
      patch.metadataCategory = clean(metadata.category);
      patch.metadataCategories = clean(metadata.category).split(',').map(clean).filter(Boolean);
    }
    if (languages.length) {
      patch.metadataLanguages = languages;
      patch.metadataLanguage = languages.join(', ');
    } else if (clean(metadata.language)) {
      patch.metadataLanguage = clean(metadata.language);
      patch.metadataLanguages = clean(metadata.language).split(',').map(clean).filter(Boolean);
    }
    updateChannelProfile(target, patch);
    return patch;
  }

  function importMetadataM3uText(text, fileName) {
    const playlist = String(text || '');
    if (!playlist.trim()) {
      log('Metadata import file was empty.', 'warn');
      return false;
    }
    const sourceName = clean(fileName || 'Metadata M3U').replace(/\.(m3u8?|txt)$/i, '') || 'Metadata M3U';
    const parsed = Parser.parseM3u(playlist, {
      source: {
        id: 'metadata-import',
        name: sourceName
      }
    });
    if (!parsed.length) {
      log('Metadata import did not contain valid M3U channels.', 'warn');
      if (els.metadataImportStatus) els.metadataImportStatus.textContent = 'No valid M3U channels found.';
      return false;
    }
    const importedAt = Date.now();
    let matched = 0;
    let logos = 0;
    let named = 0;
    parsed.forEach((metadata) => {
      const target = findMetadataTarget(metadata);
      if (!target) return;
      const patch = applyMetadataChannel(target, metadata, sourceName, importedAt);
      matched += 1;
      if (patch.metadataLogo) logos += 1;
      if (patch.metadataName) named += 1;
    });
    buildFacets();
    saveSettings();
    renderAll();
    const message = 'Imported metadata from ' + sourceName + ': matched ' + matched + ' of ' + parsed.length + ' channel(s), ' + logos + ' logo(s), ' + named + ' name(s).';
    if (els.metadataImportStatus) els.metadataImportStatus.textContent = message;
    log(message, matched ? '' : 'warn');
    return matched > 0;
  }

  async function importMetadataM3uFromHostOrFile() {
    if (Bridge && Bridge.fileDialog && typeof Bridge.fileDialog.open === 'function') {
      try {
        const response = await Bridge.fileDialog.open({
          title: 'Import M3U metadata',
          message: 'Choose a M3U/M3U8 file to copy logos and channel metadata into matching existing channels. Stream URLs are not changed.',
          accept: 'audio/x-mpegurl,application/vnd.apple.mpegurl,.m3u,.m3u8,.txt',
          loadContent: true,
          maxTextBytes: 8 * 1024 * 1024,
          allowFile: true,
          allowHome: true
        });
        const file = extractOpenDialogFile(response, 'metadata.m3u');
        if (file && file.text) {
          importMetadataM3uText(file.text, file.name);
          return;
        }
      } catch (error) {
        log('Vellum file picker unavailable; using browser file picker.', 'warn');
      }
    }
    if (els.fallbackMetadataM3uFileInput) {
      els.fallbackMetadataM3uFileInput.value = '';
      els.fallbackMetadataM3uFileInput.click();
    }
  }

  function defaultSourceIds() {
    return new Set((SourceStore.DEFAULT_SOURCES || []).map((source) => source.id));
  }

  function mergeCustomSources(existing, incoming) {
    const defaults = defaultSourceIds();
    const map = new Map();
    SourceStore.normalizeSources(existing).forEach((source) => {
      if (!defaults.has(source.id)) map.set(source.id || source.url, source);
    });
    SourceStore.normalizeSources(incoming).forEach((source) => {
      if (!defaults.has(source.id)) map.set(source.id || source.url, source);
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  function downloadTextFile(fileName, text, mimeType) {
    const blob = new Blob([String(text || '')], { type: mimeType || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName || 'download.txt';
    document.body.appendChild(anchor);
    anchor.click();
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
      anchor.remove();
    }, 0);
  }

  async function exportSourceConfig() {
    const includesXcCredentials = state.customSources.some((source) => sourceIsXc(source));
    if (includesXcCredentials) {
      const message = 'This source export includes XC usernames and passwords in readable JSON. Store it securely.';
      let confirmed = false;
      if (Bridge && typeof Bridge.confirm === 'function') {
        try {
          confirmed = await Bridge.confirm('Export XC credentials?', message, {
            confirmText: 'Export',
            cancelText: 'Cancel',
            type: 'warning'
          });
        } catch (_error) {
          confirmed = false;
        }
      } else {
        confirmed = window.confirm(message);
      }
      if (!confirmed) {
        log('Source export cancelled.');
        return false;
      }
    }
    const payload = {
      type: 'vellum-iptv-source-config',
      version: SOURCE_EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      customSources: state.customSources.slice(),
      enabledSourceIds: normalizedEnabledSourceIds(state.enabledSourceIds),
      sourceMappings: Object.assign({}, state.sourceMappings),
      favorites: Object.assign({}, state.favorites),
      epgSources: normalizeEpgSources(state.epgSources),
      activeEpgSourceId: clean(state.activeEpgSourceId),
      channelProfiles: Object.assign({}, state.channelProfiles)
    };
    downloadTextFile('vellum-iptv-sources-and-favorites.json', JSON.stringify(payload, null, 2), 'application/json');
    log('Exported IPTV sources, EPG guides, favorites, mappings, and channel health.');
    return true;
  }

  async function importSourceConfigText(text, fileName) {
    let payload;
    try {
      payload = JSON.parse(String(text || ''));
    } catch (error) {
      log('Source import failed: JSON could not be parsed.', 'error');
      return false;
    }
    if (!payload || typeof payload !== 'object') {
      log('Source import failed: empty config.', 'error');
      return false;
    }
    const incomingCustom = Array.isArray(payload.customSources) ? payload.customSources : [];
    state.customSources = mergeCustomSources(state.customSources, incomingCustom);
    state.sources = SourceStore.normalizeSources(state.customSources);
    state.sourceMappings = Object.assign({}, state.sourceMappings, payload.sourceMappings && typeof payload.sourceMappings === 'object' ? payload.sourceMappings : {});
    state.favorites = Object.assign({}, state.favorites, payload.favorites && typeof payload.favorites === 'object' ? payload.favorites : {});
    state.channelProfiles = Object.assign({}, state.channelProfiles, payload.channelProfiles && typeof payload.channelProfiles === 'object' ? payload.channelProfiles : {});
    state.epgSources = normalizeEpgSources(state.epgSources.concat(Array.isArray(payload.epgSources) ? payload.epgSources : []));
    state.activeEpgSourceId = clean(payload.activeEpgSourceId) || state.activeEpgSourceId;
    state.enabledSourceIds = normalizedEnabledSourceIds(payload.enabledSourceIds);
    if (!sourceExists(state.sourceId)) state.sourceId = MERGED_SOURCE_ID;
    saveSettings();
    renderSources();
    await loadSource(false);
    log('Imported IPTV source config from ' + (fileName || 'JSON') + '.');
    return true;
  }

  async function importSourceConfigFromHostOrFile() {
    if (Bridge && Bridge.fileDialog && typeof Bridge.fileDialog.open === 'function') {
      try {
        const response = await Bridge.fileDialog.open({
          title: 'Import IPTV source config',
          message: 'Choose a JSON export from Vellum IPTV.',
          accept: 'application/json,.json',
          loadContent: true,
          maxTextBytes: 4 * 1024 * 1024,
          allowFile: true,
          allowHome: true
        });
        const file = extractOpenDialogFile(response, 'vellum-iptv-sources.json');
        if (file && file.text) {
          await importSourceConfigText(file.text, file.name);
          return;
        }
      } catch (error) {
        log('Vellum file picker unavailable; using browser file picker.', 'warn');
      }
    }
    if (els.fallbackSourceConfigFileInput) {
      els.fallbackSourceConfigFileInput.value = '';
      els.fallbackSourceConfigFileInput.click();
    }
  }

  function epgMatchExportMap() {
    const matches = {};
    Object.keys(state.channelProfiles || {}).sort().forEach((key) => {
      const profile = normalizeChannelProfile(state.channelProfiles[key]);
      if (!profile.epgChannelId && !profile.epgVerifiedChannelId) return;
      matches[key] = {
        epgChannelId: profile.epgChannelId,
        epgVerifiedChannelId: profile.epgVerifiedChannelId,
        epgVerifiedAt: profile.epgVerifiedAt,
        updatedAt: profile.updatedAt || Date.now()
      };
    });
    return matches;
  }

  function exportEpgMatches() {
    const matches = epgMatchExportMap();
    if (!Object.keys(matches).length) {
      log('No EPG matches to export.', 'warn');
      return;
    }
    const payload = {
      type: 'vellum-iptv-epg-matches',
      version: EPG_MATCH_EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      guide: {
        sourceName: state.epg.sourceName,
        sourceUrl: state.epg.sourceUrl,
        programCount: state.epg.programCount
      },
      matches
    };
    downloadTextFile('vellum-iptv-epg-matches.json', JSON.stringify(payload, null, 2), 'application/json');
    log('Exported ' + Object.keys(matches).length + ' EPG match(es).');
  }

  async function importEpgMatchesText(text, fileName) {
    let payload;
    try {
      payload = JSON.parse(String(text || ''));
    } catch (error) {
      log('EPG match import failed: JSON could not be parsed.', 'error');
      return false;
    }
    const rawMatches = payload && payload.matches && typeof payload.matches === 'object'
      ? payload.matches
      : (payload && payload.channelProfiles && typeof payload.channelProfiles === 'object' ? payload.channelProfiles : null);
    if (!rawMatches) {
      log('EPG match import failed: no matches found.', 'error');
      return false;
    }
    let imported = 0;
    Object.keys(rawMatches).forEach((key) => {
      const match = rawMatches[key] || {};
      const epgChannelId = clean(match.epgChannelId);
      const epgVerifiedChannelId = clean(match.epgVerifiedChannelId);
      if (!key || (!epgChannelId && !epgVerifiedChannelId)) return;
      const existing = normalizeChannelProfile(state.channelProfiles[key] || {});
      state.channelProfiles[key] = normalizeChannelProfile(Object.assign(existing, {
        epgChannelId,
        epgVerifiedChannelId,
        epgVerifiedAt: Math.max(0, Number(match.epgVerifiedAt) || 0),
        updatedAt: Date.now()
      }));
      imported += 1;
    });
    saveSettings();
    renderAll();
    log('Imported ' + imported + ' EPG match(es) from ' + (fileName || 'JSON') + '.');
    return imported > 0;
  }

  async function importEpgMatchesFromHostOrFile() {
    if (Bridge && Bridge.fileDialog && typeof Bridge.fileDialog.open === 'function') {
      try {
        const response = await Bridge.fileDialog.open({
          title: 'Import EPG matches',
          message: 'Choose a Vellum IPTV EPG match JSON export.',
          accept: 'application/json,.json',
          loadContent: true,
          maxTextBytes: 2 * 1024 * 1024,
          allowFile: true,
          allowHome: true
        });
        const file = extractOpenDialogFile(response, 'vellum-iptv-epg-matches.json');
        if (file && file.text) {
          await importEpgMatchesText(file.text, file.name);
          return;
        }
      } catch (error) {
        log('Vellum file picker unavailable; using browser file picker.', 'warn');
      }
    }
    if (els.fallbackEpgMatchFileInput) {
      els.fallbackEpgMatchFileInput.value = '';
      els.fallbackEpgMatchFileInput.click();
    }
  }

  function m3uEscape(value) {
    return String(value || '').replace(/"/g, "'");
  }

  function channelsToM3u(channels) {
    const lines = ['#EXTM3U'];
    (Array.isArray(channels) ? channels : []).forEach((channel) => {
      const attrs = [
        'tvg-id="' + m3uEscape(channel.id || '') + '"',
        'tvg-name="' + m3uEscape(channel.name || '') + '"',
        channel.logo ? 'tvg-logo="' + m3uEscape(channel.logo) + '"' : '',
        channel.country ? 'tvg-country="' + m3uEscape(channel.country) + '"' : '',
        channel.language ? 'tvg-language="' + m3uEscape(channel.language) + '"' : '',
        channel.category ? 'group-title="' + m3uEscape(channel.category) + '"' : ''
      ].filter(Boolean).join(' ');
      lines.push('#EXTINF:-1 ' + attrs + ',' + (channel.name || 'Unnamed channel'));
      lines.push(channel.url);
    });
    return lines.join('\n') + '\n';
  }

  async function exportCuratedM3u() {
    const sources = mergeSources();
    const allChannels = [];
    for (const source of sources) {
      try {
        const channels = await loadChannelsForSource(source, false);
        channels.filter(channelIsLocallyWorking).forEach((channel) => allChannels.push(channel));
      } catch (error) {
        log('Skipped source while exporting curated list: ' + source.name, 'warn');
      }
    }
    const curated = mergeChannelSets(allChannels);
    if (!curated.length) {
      log('No working channels found for curated export. Test channels or mark Works for me first.', 'warn');
      return;
    }
    downloadTextFile('vellum-iptv-curated-working.m3u', channelsToM3u(curated), 'audio/x-mpegurl');
    log('Exported curated working M3U with ' + curated.length + ' channel(s).');
  }

  function channelsFromStoredFavorites() {
    const channels = [];
    Object.keys(state.favorites || {}).forEach((key) => {
      const favorite = state.favorites[key] || {};
      const channel = state.channels.find((candidate) => channelKey(candidate) === key) || favorite;
      if (channel && channel.url) {
        channels.push(Object.assign({}, channel, {
          name: channel.name || favorite.name || 'Favorite channel',
          sourceId: channel.sourceId || favorite.sourceId || 'favorites',
          sourceName: channel.sourceName || favorite.sourceName || 'Favorites'
        }));
      }
    });
    return mergeChannelSets(channels);
  }

  function exportFavoritesM3u() {
    const favorites = channelsFromStoredFavorites();
    if (!favorites.length) {
      log('No favorite channels to export.', 'warn');
      return;
    }
    downloadTextFile('vellum-iptv-favorites.m3u', channelsToM3u(favorites), 'audio/x-mpegurl');
    log('Exported favorites M3U with ' + favorites.length + ' channel(s).');
  }

  function exportMyListM3u() {
    const favorites = channelsFromStoredFavorites();
    const working = state.channels.filter(channelIsLocallyWorking);
    const list = mergeChannelSets(favorites.concat(working));
    if (!list.length) {
      log('No favorites or locally working channels to export.', 'warn');
      return;
    }
    downloadTextFile('vellum-iptv-my-list.m3u', channelsToM3u(list), 'audio/x-mpegurl');
    log('Exported my list M3U with ' + list.length + ' channel(s).');
  }

  function readFallbackFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('File read failed'));
      reader.readAsText(file, 'utf-8');
    });
  }

  async function importM3uFromHostOrFile() {
    if (Bridge && Bridge.fileDialog && typeof Bridge.fileDialog.open === 'function') {
      try {
        const response = await Bridge.fileDialog.open({
          title: 'Import M3U playlist',
          message: 'Choose a local .m3u or .m3u8 playlist to add as an IPTV source.',
          accept: 'audio/x-mpegurl,application/vnd.apple.mpegurl,.m3u,.m3u8',
          loadContent: true,
          maxTextBytes: 8 * 1024 * 1024,
          allowFile: true,
          allowHome: true
        });
        const file = extractOpenDialogFile(response, 'Imported M3U');
        if (file && file.text) {
          showImportPreview(file.text, file.name);
          return;
        }
      } catch (error) {
        log('Vellum file picker unavailable; using browser file picker.', 'warn');
      }
    }
    if (els.fallbackM3uFileInput) {
      els.fallbackM3uFileInput.value = '';
      els.fallbackM3uFileInput.click();
    }
  }

  function renderEpgStatus() {
    renderEpgSourceManager();
    renderEpgReview();
    if (els.epgSourceUrlInput && document.activeElement !== els.epgSourceUrlInput) {
      els.epgSourceUrlInput.value = clean(state.settings.epgUrl || state.epg.sourceUrl);
    }
    if (els.epgSourceNameInput && document.activeElement !== els.epgSourceNameInput) {
      els.epgSourceNameInput.value = clean(state.settings.epgName || state.epg.sourceName);
    }
    if (els.epgCountPill) els.epgCountPill.textContent = String(state.epg.programCount || 0);
    if (els.epgStatus) {
      const loaded = state.epg.programCount > 0;
      const parts = [];
      if (loaded) {
        parts.push((state.epg.sourceName || 'XMLTV guide') + ': ' + state.epg.programCount + ' program(s)');
        parts.push('loaded ' + formatDateTime(state.epg.loadedAt));
      } else {
        parts.push(state.epg.status || 'No XMLTV guide loaded.');
      }
      els.epgStatus.textContent = parts.join(' - ');
    }
    if (els.clearEpgBtn) els.clearEpgBtn.disabled = !state.epg.programCount;
    if (els.autoMatchVisibleEpgBtn) els.autoMatchVisibleEpgBtn.disabled = !state.epg.programCount || !state.channels.length;
    if (els.epgBulkMatchStatus && !state.epg.programCount) {
      els.epgBulkMatchStatus.textContent = 'Load XMLTV to auto-match visible channels.';
    }
  }

  function renderEpgSourceManager() {
    state.epgSources = normalizeEpgSources(state.epgSources);
    if (els.epgSourceSelect && document.activeElement !== els.epgSourceSelect) {
      els.epgSourceSelect.innerHTML = '';
      const empty = document.createElement('option');
      empty.value = '';
      empty.textContent = state.epgSources.length ? 'Select saved guide...' : 'No saved guides';
      els.epgSourceSelect.appendChild(empty);
      state.epgSources.forEach((source) => {
        const option = document.createElement('option');
        option.value = source.id;
        option.textContent = source.name
          + (source.programCount ? ' - ' + source.programCount + ' programs' : '')
          + (source.url ? ' - URL' : ' - imported');
        option.selected = source.id === state.activeEpgSourceId;
        els.epgSourceSelect.appendChild(option);
      });
      els.epgSourceSelect.disabled = !state.epgSources.length;
    }
    const selectedId = clean(els.epgSourceSelect && els.epgSourceSelect.value || state.activeEpgSourceId);
    const hasSelection = !!state.epgSources.find((source) => source.id === selectedId);
    if (els.loadSavedEpgBtn) els.loadSavedEpgBtn.disabled = !hasSelection;
    if (els.removeEpgSourceBtn) els.removeEpgSourceBtn.disabled = !hasSelection;
    if (els.saveEpgSourceBtn) {
      const hasInput = !!clean(els.epgSourceUrlInput && els.epgSourceUrlInput.value || state.settings.epgUrl || state.epg.sourceUrl);
      els.saveEpgSourceBtn.disabled = !state.epg.programCount && !hasInput;
    }
    if (els.exportEpgMatchesBtn) els.exportEpgMatchesBtn.disabled = !Object.keys(epgMatchExportMap()).length;
  }

  function selectedEpgSource() {
    const id = clean(els.epgSourceSelect && els.epgSourceSelect.value || state.activeEpgSourceId);
    return state.epgSources.find((source) => source.id === id) || null;
  }

  function saveCurrentEpgSource() {
    const name = clean(els.epgSourceNameInput && els.epgSourceNameInput.value || state.settings.epgName || state.epg.sourceName || 'XMLTV guide');
    const url = clean(els.epgSourceUrlInput && els.epgSourceUrlInput.value || state.settings.epgUrl || state.epg.sourceUrl);
    const cache = currentEpgCachePayload();
    if (!url && !cache) {
      log('Enter an XMLTV URL or load/import a guide before saving it.', 'warn');
      return;
    }
    state.activeEpgSourceId = clean(els.epgSourceSelect && els.epgSourceSelect.value) || state.activeEpgSourceId || epgSourceIdFor(name, url);
    const source = upsertEpgSourceFromCache(cache, name, url);
    state.settings.epgUrl = source.url;
    state.settings.epgName = source.name;
    saveSettings();
    renderEpgStatus();
    log('Saved EPG guide profile: ' + source.name + '.');
  }

  async function loadSelectedEpgSource() {
    const source = selectedEpgSource();
    if (!source) {
      log('Select a saved EPG guide first.', 'warn');
      return false;
    }
    state.activeEpgSourceId = source.id;
    state.settings.epgUrl = source.url;
    state.settings.epgName = source.name;
    if (els.epgSourceUrlInput) els.epgSourceUrlInput.value = source.url;
    if (els.epgSourceNameInput) els.epgSourceNameInput.value = source.name;
    if (source.epgCache && source.epgCache.programCount) {
      applyEpgCache(source.epgCache, 'Using saved XMLTV guide.');
      saveSettings();
      renderAll();
      log('Loaded saved EPG guide: ' + source.name + '.');
      return true;
    }
    if (!source.url) {
      log('Saved EPG guide has no cache or URL to load.', 'warn');
      return false;
    }
    return loadEpgFromUrl();
  }

  function removeSelectedEpgSource() {
    const source = selectedEpgSource();
    if (!source) return;
    state.epgSources = normalizeEpgSources(state.epgSources.filter((entry) => entry.id !== source.id));
    if (state.activeEpgSourceId === source.id) state.activeEpgSourceId = '';
    saveSettings();
    renderEpgStatus();
    log('Removed saved EPG guide: ' + source.name + '.');
  }

  function epgReviewFilter() {
    const value = clean(els.epgReviewFilterSelect && els.epgReviewFilterSelect.value || state.settings.epgReviewFilter);
    return ['problems', 'unmatched', 'weak', 'verified', 'all'].includes(value) ? value : 'problems';
  }

  function epgReviewEntry(channel) {
    const quality = epgMatchQuality(channel);
    const activeId = activeEpgChannelId(channel);
    const verified = isEpgMatchVerified(channel, activeId);
    const profile = channelProfile(channel);
    const display = effectiveChannel(channel);
    return {
      channel,
      key: channelKey(channel),
      name: display.name || channel.name || 'Channel',
      quality,
      activeId,
      verified,
      pinned: !!profile.epgChannelId,
      label: activeId ? epgChannelLabel(activeId) : '',
      score: activeId ? epgChannelScore(channel, activeId) : 0
    };
  }

  function epgReviewEntries() {
    if (!state.epg.programCount) return [];
    const filter = epgReviewFilter();
    return visibleChannels()
      .map(epgReviewEntry)
      .filter((entry) => {
        if (filter === 'all') return true;
        if (filter === 'verified') return entry.verified;
        if (filter === 'unmatched') return entry.quality.level === 'fail' || !entry.activeId;
        if (filter === 'weak') return entry.quality.level === 'warn' && !entry.verified;
        return !entry.verified && (entry.quality.level === 'fail' || entry.quality.level === 'warn' || !entry.activeId);
      })
      .sort((a, b) => {
        const rank = { fail: 0, warn: 1, none: 2, good: 3 };
        const delta = (rank[a.quality.level] ?? 9) - (rank[b.quality.level] ?? 9);
        if (delta) return delta;
        return a.name.localeCompare(b.name);
      })
      .slice(0, 120);
  }

  function renderEpgReview() {
    if (els.epgReviewFilterSelect && document.activeElement !== els.epgReviewFilterSelect) {
      els.epgReviewFilterSelect.value = epgReviewFilter();
    }
    if (!els.epgReviewSummary && !els.epgReviewList) return;
    if (!state.epg.programCount) {
      if (els.epgReviewSummary) els.epgReviewSummary.textContent = 'Load XMLTV to review EPG matches.';
      if (els.epgReviewList) {
        els.epgReviewList.classList.add('empty');
        els.epgReviewList.textContent = 'No guide loaded.';
      }
      return;
    }
    const entries = visibleChannels().map(epgReviewEntry);
    const unmatched = entries.filter((entry) => entry.quality.level === 'fail' || !entry.activeId).length;
    const weak = entries.filter((entry) => entry.quality.level === 'warn' && !entry.verified).length;
    const verified = entries.filter((entry) => entry.verified).length;
    const shown = epgReviewEntries();
    if (els.epgReviewSummary) {
      els.epgReviewSummary.textContent = entries.length + ' visible channel(s): '
        + unmatched + ' unmatched, ' + weak + ' weak, ' + verified + ' verified.';
    }
    if (!els.epgReviewList) return;
    els.epgReviewList.innerHTML = '';
    if (!shown.length) {
      els.epgReviewList.classList.add('empty');
      els.epgReviewList.textContent = 'No channels in this review filter.';
      return;
    }
    els.epgReviewList.classList.remove('empty');
    const fragment = document.createDocumentFragment();
    shown.forEach((entry) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'epg-review-row ' + (entry.verified ? 'verified' : entry.quality.level === 'good' ? 'good' : entry.quality.level === 'warn' ? 'weak' : 'missing');
      const title = document.createElement('span');
      title.className = 'epg-review-title';
      title.textContent = entry.name;
      const status = document.createElement('span');
      status.className = 'epg-review-status';
      status.textContent = entry.verified ? 'Verified' : entry.quality.label;
      const detail = document.createElement('span');
      detail.className = 'epg-review-detail';
      detail.textContent = entry.activeId
        ? (entry.label + (entry.score ? ' / score ' + entry.score : ''))
        : (entry.quality.detail || 'No XMLTV channel selected.');
      row.appendChild(title);
      row.appendChild(status);
      row.appendChild(detail);
      row.addEventListener('click', () => {
        state.selectedChannelKey = entry.key;
        state.settings.epgView = 'channels';
        saveSettings();
        renderAll();
      });
      fragment.appendChild(row);
    });
    els.epgReviewList.appendChild(fragment);
  }

  function renderReminderStatus() {
    state.epgReminders = normalizeReminders(state.epgReminders);
    const pending = state.epgReminders.filter((reminder) => !reminder.firedAt && reminder.programStart > Date.now());
    if (els.reminderStatus) {
      if (!pending.length) {
        els.reminderStatus.textContent = 'No programme reminders.';
      } else {
        const next = pending[0];
        els.reminderStatus.textContent = pending.length + ' reminder(s). Next: ' + next.channelName + ' - ' + next.programTitle + ' at ' + formatClock(next.programStart) + '.';
      }
    }
    if (els.reminderList) {
      els.reminderList.innerHTML = '';
      const list = pending.slice(0, 8);
      if (!list.length) {
        els.reminderList.classList.add('empty');
        els.reminderList.textContent = 'No upcoming reminders.';
      } else {
        els.reminderList.classList.remove('empty');
        const fragment = document.createDocumentFragment();
        list.forEach((reminder) => {
          const row = document.createElement('div');
          row.className = 'reminder-row';
          const main = document.createElement('div');
          main.className = 'reminder-main';
          const title = document.createElement('div');
          title.className = 'reminder-title';
          title.textContent = reminder.channelName + ' - ' + reminder.programTitle;
          const meta = document.createElement('div');
          meta.className = 'reminder-meta';
          meta.textContent = 'Starts ' + formatProgramDate(reminder.programStart) + ' ' + formatClock(reminder.programStart)
            + ', reminds ' + formatClock(reminder.remindAt);
          main.appendChild(title);
          main.appendChild(meta);
          const actions = document.createElement('div');
          actions.className = 'reminder-actions';
          const watch = document.createElement('button');
          watch.type = 'button';
          watch.textContent = 'Watch';
          watch.disabled = !channelForReminder(reminder);
          watch.addEventListener('click', () => loadReminderChannel(reminder.id));
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.textContent = 'Remove';
          remove.addEventListener('click', () => removeReminder(reminder.id));
          actions.appendChild(watch);
          actions.appendChild(remove);
          row.appendChild(main);
          row.appendChild(actions);
          fragment.appendChild(row);
        });
        els.reminderList.appendChild(fragment);
      }
    }
    if (els.clearRemindersBtn) els.clearRemindersBtn.disabled = !state.epgReminders.length;
  }

  function applyParsedXmltv(parsed, sourceName, sourceUrl) {
    const packed = packEpgData(parsed, sourceName, sourceUrl);
    if (!packed.programCount) {
      clearEpgCache('XMLTV guide did not contain usable programmes.');
      renderAll();
      saveSettings();
      return false;
    }
    applyEpgCache(packed, 'Loaded ' + packed.programCount + ' XMLTV program(s).');
    state.settings.epgUrl = clean(sourceUrl);
    state.settings.epgName = clean(sourceName || packed.sourceName);
    upsertEpgSourceFromCache(packed, state.settings.epgName, state.settings.epgUrl);
    saveSettings();
    renderAll();
    log('Loaded EPG: ' + packed.programCount + ' program(s) from ' + packed.sourceName + '.');
    return true;
  }

  async function importXmltvText(text, fileName, preferredName) {
    if (!XmltvParser || typeof XmltvParser.parseXmltv !== 'function') {
      log('XMLTV parser is unavailable.', 'error');
      return false;
    }
    const xml = String(text || '');
    if (!xml.trim()) {
      clearEpgCache('Imported XMLTV file was empty.');
      renderAll();
      saveSettings();
      log('Imported XMLTV file was empty.', 'warn');
      return false;
    }
    try {
      const parsed = XmltvParser.parseXmltv(xml);
      const displayName = clean(preferredName || fileName || 'Imported XMLTV').replace(/\.(xmltv|xml|txt)$/i, '') || 'Imported XMLTV';
      return applyParsedXmltv(parsed, displayName, '');
    } catch (error) {
      clearEpgCache('XMLTV parse failed: ' + String(error && error.message || 'invalid XML'));
      renderAll();
      saveSettings();
      log(state.epg.status, 'error');
      return false;
    }
  }

  async function importXmltvFromHostOrFile() {
    if (Bridge && Bridge.fileDialog && typeof Bridge.fileDialog.open === 'function') {
      try {
        const response = await Bridge.fileDialog.open({
          title: 'Import XMLTV guide',
          message: 'Choose a local XMLTV .xml file to use as TV guide data.',
          accept: 'text/xml,application/xml,.xml,.xmltv',
          loadContent: true,
          maxTextBytes: 24 * 1024 * 1024,
          allowFile: true,
          allowHome: true
        });
        const file = extractOpenDialogFile(response, 'Imported XMLTV');
        if (file && file.text) {
          await importXmltvText(file.text, file.name);
          return;
        }
      } catch (error) {
        log('Vellum file picker unavailable; using browser file picker.', 'warn');
      }
    }
    if (els.fallbackXmltvFileInput) {
      els.fallbackXmltvFileInput.value = '';
      els.fallbackXmltvFileInput.click();
    }
  }

  async function testXcFromForm() {
    const source = xcSourceFromInputs();
    if (!source) {
      setXcStatus('Enter a valid XC server, username, and password.', 'error');
      return false;
    }
    const activityToken = beginXcActivity('Testing XC login', 'Preparing account request.');
    setXcStatus('Testing XC login...');
    try {
      const payload = await authenticateXcSource(source);
      updateXcActivity('Checking the account response.', 'loading');
      const account = XcApi.accountSummary(payload);
      const connections = account.maxConnections
        ? account.activeConnections + '/' + account.maxConnections + ' connection(s)'
        : account.activeConnections + ' active connection(s)';
      setXcStatus(account.status + ' - ' + connections
        + (account.expiresAt ? ' - expires ' + formatDateTime(account.expiresAt) : '')
        + (account.trial ? ' - trial account' : ''), 'success');
      return true;
    } catch (error) {
      setXcStatus(String(error && error.message || 'XC login failed.'), 'error');
      return false;
    } finally {
      endXcActivity(activityToken);
    }
  }

  async function addOrUpdateXcSource() {
    const input = xcSourceFromInputs();
    if (!input) {
      setXcStatus('Enter a valid XC server, username, and password.', 'error');
      return false;
    }
    const activityToken = beginXcActivity('Adding XC source', 'Preparing account verification.');
    setXcStatus('Verifying XC account...');
    try {
      const authPayload = await authenticateXcSource(input);
      updateXcActivity('Saving the source and preparing its channel list.', 'loading');
      const added = SourceStore.addXcSource(
        state.customSources,
        input.name,
        input.serverUrl,
        input.username,
        input.password,
        input.outputFormat
      );
      if (!added) throw new Error('XC source settings are invalid.');
      state.customSources = added.customSources;
      state.sources = SourceStore.normalizeSources(state.customSources);
      state.enabledSourceIds = normalizedEnabledSourceIds(state.enabledSourceIds.concat(added.source.id));
      state.sourceId = added.source.id;
      delete state.cache[added.source.id];
      saveSettings();
      renderSources();
      populateSourceFormForSelection();
      const account = XcApi.accountSummary(authPayload);
      setXcStatus((added.updated ? 'Updated' : 'Added') + ' XC source. Account status: ' + account.status + '.', 'success');
      await loadSource(true);
      return true;
    } catch (error) {
      setXcStatus(String(error && error.message || 'Could not add XC source.'), 'error');
      log('XC source was not added: ' + String(error && error.message || 'unknown error'), 'error');
      return false;
    } finally {
      endXcActivity(activityToken);
    }
  }

  async function loadSelectedXcEpg() {
    const source = selectedSource();
    if (!sourceIsXc(source)) {
      setXcStatus('Select a saved XC source before loading its EPG.', 'error');
      return false;
    }
    if (!XmltvParser || typeof XmltvParser.parseXmltv !== 'function') {
      setXcStatus('XMLTV parser is unavailable.', 'error');
      return false;
    }
    const activityToken = beginXcActivity('Loading XC guide', 'Preparing XMLTV request.');
    setBusy(true, 'Loading guide');
    setOverlay('Loading XC guide', source.name);
    setXcStatus('Downloading XC XMLTV guide...');
    try {
      const xml = await requestXcResource(source, { resource: 'xmltv' });
      updateXcActivity('Parsing the received XMLTV guide.', 'loading');
      const parsed = XmltvParser.parseXmltv(String(xml || ''));
      const loaded = applyParsedXmltv(parsed, source.name + ' XC guide', '');
      if (!loaded) throw new Error('XC guide did not contain usable programmes.');
      setXcStatus('Loaded XC guide with ' + state.epg.programCount + ' programme(s).', 'success');
      setOverlay('', '');
      return true;
    } catch (error) {
      const message = String(error && error.message || 'XC guide could not be loaded.');
      setXcStatus(message, 'error');
      setOverlay('XC guide failed', message, 'error');
      log('XC EPG load failed: ' + message, 'error');
      return false;
    } finally {
      setBusy(false);
      endXcActivity(activityToken);
    }
  }

  async function loadEpgFromUrl() {
    const url = clean(els.epgSourceUrlInput && els.epgSourceUrlInput.value || state.settings.epgUrl);
    if (!url) {
      log('Enter an XMLTV URL first.', 'warn');
      return false;
    }
    if (!XmltvParser || typeof XmltvParser.parseXmltv !== 'function') {
      log('XMLTV parser is unavailable.', 'error');
      return false;
    }
    const name = clean(els.epgSourceNameInput && els.epgSourceNameInput.value || state.settings.epgName || 'XMLTV guide');
    if (els.loadEpgBtn) els.loadEpgBtn.disabled = true;
    if (els.epgStatus) els.epgStatus.textContent = 'Loading XMLTV guide...';
    try {
      const xml = await fetchText(url);
      const parsed = XmltvParser.parseXmltv(xml);
      return applyParsedXmltv(parsed, name, url);
    } catch (error) {
      clearEpgCache('XMLTV load failed: ' + String(error && error.message || 'could not load guide'));
      renderAll();
      saveSettings();
      log(state.epg.status + '. XMLTV must be reachable directly by the browser.', 'error');
      return false;
    } finally {
      if (els.loadEpgBtn) els.loadEpgBtn.disabled = false;
    }
  }

  async function loadSource(forceRefresh) {
    const source = selectedSource();
    if (!source) return;
    const selectedId = state.sourceId;
    const loadSeq = ++state.sourceLoadSeq;
    setBusy(true, 'Loading');
    updateTopStatus('Loading ' + source.name + '...');
    setOverlay('Loading IPTV playlist', source.name);
    try {
      if (isVirtualSource(source)) {
        const sources = mergeSources();
        if (!sources.length) throw new Error('No sources selected for merged loading.');
        const allChannels = [];
        let failures = 0;
        for (const childSource of sources) {
          try {
            const childChannels = await loadChannelsForSource(childSource, forceRefresh);
            childChannels.forEach((channel) => allChannels.push(channel));
          } catch (childError) {
            failures += 1;
            log('Source failed inside merge: ' + childSource.name + ' - ' + String(childError && childError.message || 'unknown error'), 'warn');
          }
        }
        if (loadSeq !== state.sourceLoadSeq || selectedId !== state.sourceId) {
          log('Ignored stale merged playlist response.', 'warn');
          return;
        }
        const candidates = source.id === CURATED_SOURCE_ID ? allChannels.filter(channelIsLocallyWorking) : allChannels;
        state.channels = mergeChannelSets(candidates);
        buildFacets();
        renderAll();
        saveSettings();
        updateTopStatus(state.channels.length + ' channels from ' + source.name + (failures ? ' (' + failures + ' source failed).' : '.'));
        setOverlay('', '');
        return;
      }
      state.channels = await loadChannelsForSource(source, forceRefresh);
      if (loadSeq !== state.sourceLoadSeq || selectedId !== state.sourceId) {
        log('Ignored stale playlist response from ' + source.name + '.', 'warn');
        return;
      }
      buildFacets();
      renderAll();
      saveSettings();
      updateTopStatus(state.channels.length + ' channels from ' + source.name + '.');
      setOverlay('', '');
    } catch (error) {
      if (loadSeq !== state.sourceLoadSeq || source.id !== state.sourceId) return;
      state.channels = [];
      buildFacets();
      renderAll();
      const message = String(error && error.message || 'Could not load IPTV source.');
      setOverlay('Playlist failed', message, 'error');
      updateTopStatus('Source failed.');
      log(message, 'error');
    } finally {
      if (loadSeq === state.sourceLoadSeq) setBusy(false);
    }
  }

  function buildFacets() {
    const countryFilter = sourceUsesCountryFilter();
    const countryMap = new Map();
    const categories = new Set();
    const languages = new Set();
    state.channels.forEach((channel) => {
      const display = effectiveChannel(channel);
      const country = clean(display.country) || 'Unknown';
      countryMap.set(country, (countryMap.get(country) || 0) + 1);
      (Array.isArray(display.categories) ? display.categories : []).forEach((value) => categories.add(value));
      (Array.isArray(display.languages) ? display.languages : []).forEach((value) => languages.add(value));
    });
    state.countries = Array.from(countryMap.entries()).map(([country, count]) => ({ country, count }))
      .sort((a, b) => a.country.localeCompare(b.country));
    state.categories = (countryFilter ? state.countries.map((entry) => entry.country) : Array.from(categories))
      .sort((a, b) => a.localeCompare(b));
    state.languages = Array.from(languages).sort((a, b) => a.localeCompare(b));
    if (els.categorySelect && els.categorySelect.value && !state.categories.includes(els.categorySelect.value)) {
      els.categorySelect.value = '';
    }
    if (state.settings.category && !state.categories.includes(state.settings.category)) {
      state.settings.category = '';
    }
    if (els.languageSelect && els.languageSelect.value && !state.languages.includes(els.languageSelect.value)) {
      els.languageSelect.value = '';
    }
    if (state.settings.language && !state.languages.includes(state.settings.language)) {
      state.settings.language = '';
    }
  }

  function renderSelectOptions(select, values, selected, allLabel, labelFormatter) {
    if (!select) return;
    select.innerHTML = '';
    const all = document.createElement('option');
    all.value = '';
    all.textContent = allLabel;
    select.appendChild(all);
    values.forEach((value) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = labelFormatter ? labelFormatter(value) : value;
      if (value === selected) option.selected = true;
      select.appendChild(option);
    });
  }

  function renderProfileFilterOptions() {
    if (!els.profileFilterSelect) return;
    const selected = clean(els.profileFilterSelect.value || state.settings.profileFilter);
    els.profileFilterSelect.innerHTML = '';
    [
      { value: '', label: 'All profiles' },
      { value: 'favorites', label: 'Favorites' }
    ]
      .concat(SMART_CHANNEL_PROFILES.map((profile) => ({ value: 'smart:' + profile.id, label: profile.label })))
      .concat(customChannelProfileOptions())
      .forEach((entry) => {
        const option = document.createElement('option');
        option.value = entry.value;
        option.textContent = entry.label;
        if (entry.value === selected) option.selected = true;
        els.profileFilterSelect.appendChild(option);
      });
    if (selected && els.profileFilterSelect.value !== selected) {
      els.profileFilterSelect.value = '';
      state.settings.profileFilter = '';
    }
  }

  function autoHideFailureThreshold() {
    const value = els.autoHideFailureCountInput ? els.autoHideFailureCountInput.value : state.settings.autoHideFailureCount;
    return Math.max(1, Math.min(20, Math.round(Number(value) || 3)));
  }

  function channelQualityScore(channel) {
    const profile = channelProfile(channel);
    let score = Math.max(0, Math.min(100, Number(profile.healthScore) || 0));
    if (state.favorites[channelKey(channel)]) score += 250;
    if (profile.working || profile.lastWorkedAt) score += 100;
    if (profile.dead) score -= 400;
    if (profile.lastFailureAt) score -= Math.min(120, (profile.failureCount || 0) * 30);
    return score;
  }

  function channelProfileHaystack(channel) {
    const display = effectiveChannel(channel);
    return [
      display.name,
      display.country,
      formatCountryName(display.country),
      display.category,
      display.language,
      channel && channel.sourceName,
      channel && channel.url
    ].join(' ').toLowerCase();
  }

  function smartProfileMatches(channel, profileId) {
    const smart = SMART_CHANNEL_PROFILES.find((entry) => entry.id === clean(profileId));
    if (!smart || !channel) return false;
    const profile = storedChannelProfile(channel) || defaultProfile();
    const display = effectiveChannel(channel);
    if (smart.health === 'working') return !!(profile.working || profile.lastWorkedAt) && !profile.dead;
    if (smart.country && clean(display.country).toUpperCase() === smart.country) return true;
    const haystack = channelProfileHaystack(channel);
    return (smart.hints || []).some((hint) => haystack.includes(String(hint).toLowerCase()));
  }

  function channelProfileTags(channel) {
    const profile = storedChannelProfile(channel);
    return Array.isArray(profile && profile.profileTags) ? profile.profileTags.map(normalizeProfileTag).filter(Boolean) : [];
  }

  function channelMatchesProfileFilter(channel, filter) {
    const value = clean(filter);
    if (!value) return true;
    if (value === 'favorites') return !!state.favorites[channelKey(channel)];
    if (value.startsWith('smart:')) return smartProfileMatches(channel, value.slice(6));
    if (value.startsWith('tag:')) return channelProfileTags(channel).includes(normalizeProfileTag(value.slice(4)));
    return true;
  }

  function customChannelProfileOptions() {
    const tags = new Set();
    Object.keys(state.channelProfiles || {}).forEach((key) => {
      const profile = normalizeChannelProfile(state.channelProfiles[key]);
      profile.profileTags.forEach((tag) => tags.add(tag));
    });
    return Array.from(tags)
      .sort((a, b) => profileTagLabel(a).localeCompare(profileTagLabel(b)))
      .map((tag) => ({ value: 'tag:' + tag, label: profileTagLabel(tag) }));
  }

  function sortChannelsForDisplay(channels) {
    const list = Array.isArray(channels) ? channels.slice() : [];
    if (!(els.qualitySortInput ? els.qualitySortInput.checked : state.settings.qualitySort !== false)) {
      return list;
    }
    return list.sort((a, b) => {
      const scoreDelta = channelQualityScore(b) - channelQualityScore(a);
      if (scoreDelta) return scoreDelta;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }

  function channelMatchesStaticFilters(channel) {
    const display = effectiveChannel(channel);
    const category = clean(els.categorySelect && els.categorySelect.value);
    const language = clean(els.languageSelect && els.languageSelect.value);
    const profileFilter = clean(els.profileFilterSelect && els.profileFilterSelect.value) || clean(state.settings.profileFilter);
    const favoritesOnly = !!(els.favoritesOnlyInput && els.favoritesOnlyInput.checked);
    const showHidden = !!(els.showHiddenInput && els.showHiddenInput.checked);
    const autoHideDead = !!(els.autoHideDeadInput ? els.autoHideDeadInput.checked : state.settings.autoHideDead !== false);
    const storedProfile = storedChannelProfile(channel);
    if (!showHidden && storedProfile && storedProfile.hidden) return false;
    if (!showHidden && autoHideDead && storedProfile && (storedProfile.dead || storedProfile.failureCount >= autoHideFailureThreshold())) return false;
    if (favoritesOnly && !state.favorites[channelKey(channel)]) return false;
    if (!channelMatchesProfileFilter(channel, profileFilter)) return false;
    if (category && sourceUsesCountryFilter()) {
      if (display.country !== category) return false;
    } else if (category && !(Array.isArray(display.categories) && display.categories.includes(category))) {
      return false;
    }
    if (language && !(Array.isArray(display.languages) && display.languages.includes(language))) return false;
    return true;
  }

  function channelMatchesSearch(channel, search) {
    if (!search) return true;
    const display = effectiveChannel(channel);
    const channelHaystack = [
      display.name,
      display.country,
      formatCountryName(display.country),
      display.category,
      display.language,
      channel.sourceName,
      channel.url
    ].join(' ').toLowerCase();
    if (channelHaystack.includes(search)) return true;
    return epgProgramsForChannel(channel).some((program) => programSearchText(program).includes(search));
  }

  function channelMatchesFilters(channel) {
    if (!channelMatchesStaticFilters(channel)) return false;
    const search = clean(els.searchInput && els.searchInput.value).toLowerCase();
    if (search) {
      if (!channelMatchesSearch(channel, search)) return false;
    }
    return true;
  }

  function visibleChannels(limit) {
    return sortChannelsForDisplay(state.channels.filter(channelMatchesFilters))
      .slice(0, Math.max(1, Math.min(1500, Math.round(Number(limit) || MAX_RENDERED_CHANNEL_ROWS))));
  }

  function createChannelRow(channel) {
      const key = channelKey(channel);
      const profile = channelProfile(channel);
      const display = effectiveChannel(channel);
      const row = document.createElement('button');
      row.type = 'button';
      row.title = display.name + ' - ' + formatNowOnTv(channel);
      row.className = 'channel-row'
        + (key === state.selectedChannelKey ? ' active' : '')
        + (state.favorites[key] ? ' favorite' : '')
        + (profile.hidden ? ' hidden-channel' : '')
        + (profile.dead ? ' dead-channel' : '')
        + ((profile.working || profile.lastWorkedAt) && !profile.dead ? ' working-channel' : '');
      row.setAttribute('data-channel-key', key);
      const logo = document.createElement('div');
      logo.className = 'channel-logo';
      if (display.logo) {
        const img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        img.src = display.logo;
        logo.appendChild(img);
      } else {
        logo.textContent = 'TV';
      }
      const main = document.createElement('div');
      main.className = 'channel-main';
      const title = document.createElement('div');
      title.className = 'channel-title';
      title.textContent = display.name;
      const meta = document.createElement('div');
      meta.className = 'channel-meta';
      appendChannelBadge(meta, 'Country', formatCountryName(display.country));
      appendChannelBadge(meta, 'Category', display.category || '-');
      if (display.language) appendChannelBadge(meta, 'Language', display.language);
      if (display.metadataSourceName) appendChannelBadge(meta, 'Metadata', display.metadataSourceName);
      profile.profileTags.slice(0, 3).forEach((tag) => appendChannelBadge(meta, 'Profile', profileTagLabel(tag)));
      if (state.epg.programCount) {
        const epgQuality = epgMatchQuality(channel);
        appendChannelBadge(meta, 'EPG', epgQuality.level === 'good' ? 'Good' : epgQuality.level === 'warn' ? 'Weak' : 'No match');
      }
      if (Array.isArray(channel.alternatives) && channel.alternatives.length > 1) appendChannelBadge(meta, 'Sources', String(channel.alternatives.length));
      main.appendChild(title);
      main.appendChild(meta);
      const quality = document.createElement('div');
      quality.className = 'channel-quality';
      quality.textContent = formatChannelHealth(profile);
      main.appendChild(quality);
      const epg = nowNextForChannel(channel);
      const guide = document.createElement('div');
      guide.className = 'channel-epg';
      const current = document.createElement('div');
      current.className = 'channel-now';
      current.innerHTML = '<strong>Now on TV</strong> ';
      current.appendChild(document.createTextNode(epg.current ? (formatProgramRange(epg.current) + ' ' + epg.current.title) : '-'));
      guide.appendChild(current);
      if (epg.next) {
        const next = document.createElement('div');
        next.innerHTML = '<strong>Next</strong> ';
        next.appendChild(document.createTextNode(formatProgramRange(epg.next) + ' ' + epg.next.title));
        guide.appendChild(next);
      }
      main.appendChild(guide);
      const star = document.createElement('span');
      star.className = 'favorite-star';
      star.textContent = state.favorites[key] ? '*' : (profile.dead ? '!' : '');
      row.appendChild(logo);
      row.appendChild(main);
      row.appendChild(star);
      row.addEventListener('click', () => {
        state.selectedChannelKey = key;
        loadChannel(channel).catch(() => {});
      });
    return row;
  }

  function renderChannelSelectionState() {
    if (els.channelList) {
      Array.prototype.forEach.call(els.channelList.querySelectorAll('.channel-row'), (row) => {
        row.classList.toggle('active', row.getAttribute('data-channel-key') === state.selectedChannelKey);
      });
    }
    renderChannelDetails();
    renderCompatibilityControls();
    renderPlaybackHelpControls();
    updatePlaybackUi();
  }

  function renderChannelList() {
    if (!els.channelList) return;
    const renderSeq = ++state.channelRenderSeq;
    const channels = visibleChannels(MAX_RENDERED_CHANNEL_ROWS);
    els.channelList.innerHTML = '';
    if (els.channelCountPill) {
      els.channelCountPill.textContent = state.channels.length > channels.length
        ? String(channels.length) + ' / ' + String(state.channels.length)
        : String(channels.length);
    }
    if (!channels.length) {
      const empty = document.createElement('div');
      empty.className = 'channel-details empty';
      empty.textContent = state.channels.length ? 'No channels match the current filters.' : 'No channels loaded.';
      els.channelList.appendChild(empty);
      return;
    }
    if (state.channels.length > channels.length) {
      const limited = document.createElement('div');
      limited.className = 'channel-details empty channel-list-limit';
      limited.textContent = 'Showing first ' + channels.length + ' matching channels. Narrow search/category filters for more.';
      els.channelList.appendChild(limited);
    }
    let index = 0;
    function appendBatch() {
      if (renderSeq !== state.channelRenderSeq) return;
      const fragment = document.createDocumentFragment();
      const end = Math.min(channels.length, index + CHANNEL_RENDER_BATCH_SIZE);
      for (; index < end; index += 1) {
        fragment.appendChild(createChannelRow(channels[index]));
      }
      els.channelList.appendChild(fragment);
      if (index < channels.length) {
        window.setTimeout(appendBatch, 0);
      }
    }
    appendBatch();
  }

  function selectedGuideScope() {
    const value = clean(els.guideScopeSelect && els.guideScopeSelect.value) || clean(state.settings.epgScope);
    return ['all', 'now', 'soon', 'favorites'].includes(value) ? value : 'all';
  }

  function guideScopeLabel(scope) {
    switch (scope) {
      case 'now':
        return 'now on TV';
      case 'soon':
        return 'starting soon';
      case 'favorites':
        return 'favorites only';
      default:
        return 'all programmes';
    }
  }

  function programMatchesGuideScope(channel, program, scope, now) {
    if (!program) return false;
    if (scope === 'favorites' && !state.favorites[channelKey(channel)]) return false;
    if (scope === 'now') return program.start <= now && program.stop > now;
    if (scope === 'soon') return program.start > now && program.start <= now + 2 * 60 * 60 * 1000;
    return true;
  }

  function guideProgramKey(channel, program) {
    if (!channel || !program) return '';
    return [
      channelKey(channel),
      clean(program.channel),
      Number(program.start) || 0,
      Number(program.stop) || 0,
      clean(program.title)
    ].join('|');
  }

  function selectedGuideProgramEntry() {
    const key = clean(state.selectedGuideProgramKey);
    if (!key) return null;
    for (let channelIndex = 0; channelIndex < state.channels.length; channelIndex += 1) {
      const channel = state.channels[channelIndex];
      const programs = epgProgramsForChannel(channel);
      for (let programIndex = 0; programIndex < programs.length; programIndex += 1) {
        const program = programs[programIndex];
        if (guideProgramKey(channel, program) === key) {
          return { channel, program };
        }
      }
    }
    return null;
  }

  function renderGuideProgramDetails() {
    const entry = selectedGuideProgramEntry();
    if (!els.guideProgramDetails) return;
    if (!entry) {
      els.guideProgramDetails.className = 'guide-program-details empty';
      els.guideProgramDetails.textContent = 'No guide programme selected.';
      if (els.guideProgramWatchBtn) els.guideProgramWatchBtn.disabled = true;
      if (els.guideProgramReminderBtn) els.guideProgramReminderBtn.disabled = true;
      return;
    }
    const { channel, program } = entry;
    const display = effectiveChannel(channel);
    els.guideProgramDetails.className = 'guide-program-details';
    els.guideProgramDetails.innerHTML = '';
    const title = document.createElement('div');
    title.className = 'guide-program-title';
    title.textContent = program.title + (program.subtitle ? ' - ' + program.subtitle : '');
    const meta = document.createElement('div');
    meta.className = 'guide-program-meta';
    meta.textContent = [
      display.name,
      formatProgramDate(program.start) + ' ' + formatProgramRange(program),
      program.categories && program.categories.length ? program.categories.join(', ') : ''
    ].filter(Boolean).join(' / ');
    els.guideProgramDetails.appendChild(title);
    els.guideProgramDetails.appendChild(meta);
    if (program.description) {
      const desc = document.createElement('div');
      desc.className = 'guide-program-desc';
      desc.textContent = program.description;
      els.guideProgramDetails.appendChild(desc);
    }
    if (els.guideProgramWatchBtn) els.guideProgramWatchBtn.disabled = false;
    if (els.guideProgramReminderBtn) els.guideProgramReminderBtn.disabled = program.start <= Date.now();
  }

  function loadSelectedGuideProgramChannel() {
    const entry = selectedGuideProgramEntry();
    if (!entry) return;
    state.selectedChannelKey = channelKey(entry.channel);
    loadChannel(entry.channel).catch((error) => {
      log('Guide channel load failed: ' + String(error && error.message || 'unknown error'), 'error');
    });
  }

  function remindSelectedGuideProgram() {
    const entry = selectedGuideProgramEntry();
    if (!entry || entry.program.start <= Date.now()) return;
    addProgramReminder(entry.channel, entry.program, 5);
    renderGuideProgramDetails();
  }

  function guideEntries() {
    const now = Date.now();
    const end = now + 18 * 60 * 60 * 1000;
    const search = clean(els.searchInput && els.searchInput.value).toLowerCase();
    const scope = selectedGuideScope();
    const rows = [];
    state.channels.forEach((channel) => {
      if (!channelMatchesStaticFilters(channel)) return;
      if (scope === 'favorites' && !state.favorites[channelKey(channel)]) return;
      const channelMatches = !search || channelMatchesSearch(channel, search);
      epgProgramsForChannel(channel).forEach((program) => {
        if (program.stop < now - 30 * 60 * 1000 || program.start > end) return;
        if (!programMatchesGuideScope(channel, program, scope, now)) return;
        if (search && !channelMatches && !programSearchText(program).includes(search)) return;
        if (search && !programSearchText(program).includes(search)) {
          const display = effectiveChannel(channel);
          const channelText = [
            display.name,
            display.country,
            formatCountryName(display.country),
            display.category,
            display.language,
            channel.sourceName
          ].join(' ').toLowerCase();
          if (!channelText.includes(search)) return;
        }
        rows.push({
          channel,
          program,
          isNow: program.start <= now && program.stop > now
        });
      });
    });
    rows.sort((a, b) => a.program.start - b.program.start || effectiveChannel(a.channel).name.localeCompare(effectiveChannel(b.channel).name));
    return rows.slice(0, MAX_GUIDE_ROWS);
  }

  function renderGuidePanel() {
    if (!els.guidePanel) return;
    els.guidePanel.innerHTML = '';
    const rows = guideEntries();
    const loaded = state.epg.programCount > 0;
    if (els.guideSummary) {
      const filter = clean(els.categorySelect && els.categorySelect.value);
      const filterText = filter ? (sourceUsesCountryFilter() ? formatCountryName(filter) : filter) : 'all channels';
      const scopeText = guideScopeLabel(selectedGuideScope());
      els.guideSummary.textContent = loaded
        ? rows.length + ' guide row(s), ' + scopeText + ', ' + filterText + ', loaded ' + formatDateTime(state.epg.loadedAt)
        : 'No EPG loaded';
    }
    if (!loaded) {
      const empty = document.createElement('div');
      empty.className = 'guide-empty';
      empty.textContent = 'Load or import an XMLTV guide to see Now/Next and TV guide data.';
      els.guidePanel.appendChild(empty);
      return;
    }
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'guide-empty';
      empty.textContent = 'No programmes match the current guide scope, country/category, language, and search filters.';
      els.guidePanel.appendChild(empty);
      return;
    }
    const fragment = document.createDocumentFragment();
    rows.forEach(({ channel, program, isNow }) => {
      const display = effectiveChannel(channel);
      const programKey = guideProgramKey(channel, program);
      const row = document.createElement('div');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.className = 'guide-row'
        + (isNow ? ' now' : '')
        + (programKey === state.selectedGuideProgramKey ? ' selected' : '');
      const time = document.createElement('div');
      time.className = 'guide-time';
      time.textContent = (isNow ? 'Now ' : '') + formatProgramDate(program.start) + ' ' + formatProgramRange(program);
      const channelName = document.createElement('div');
      channelName.className = 'guide-channel';
      channelName.textContent = display.name;
      const body = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'guide-title';
      title.textContent = program.title + (program.subtitle ? ' - ' + program.subtitle : '');
      body.appendChild(title);
      if (program.description) {
        const desc = document.createElement('div');
        desc.className = 'guide-desc';
        desc.textContent = program.description;
        body.appendChild(desc);
      }
      if (program.categories && program.categories.length) {
        const tags = document.createElement('div');
        tags.className = 'guide-tags';
        tags.textContent = program.categories.join(', ');
        body.appendChild(tags);
      }
      if (program.start > Date.now()) {
        const actions = document.createElement('div');
        actions.className = 'guide-actions';
        const reminderButton = document.createElement('button');
        reminderButton.type = 'button';
        reminderButton.className = 'guide-reminder-btn';
        reminderButton.textContent = 'Remind 5 min before';
        reminderButton.addEventListener('click', (event) => {
          event.stopPropagation();
          addProgramReminder(channel, program, 5);
        });
        actions.appendChild(reminderButton);
        body.appendChild(actions);
      }
      row.appendChild(time);
      row.appendChild(channelName);
      row.appendChild(body);
      row.addEventListener('click', () => {
        state.selectedGuideProgramKey = programKey;
        state.selectedChannelKey = channelKey(channel);
        loadChannel(channel).catch(() => {});
      });
      row.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        row.click();
      });
      fragment.appendChild(row);
    });
    els.guidePanel.appendChild(fragment);
  }

  function renderChannelDetails() {
    const channel = selectedChannel();
    if (!els.channelDetails) return;
    if (!channel) {
      els.channelDetails.className = 'channel-details empty';
      els.channelDetails.textContent = 'No channel selected.';
      if (els.favoriteBtn) els.favoriteBtn.disabled = true;
      if (els.openUrlBtn) els.openUrlBtn.disabled = true;
      if (els.copyUrlBtn) els.copyUrlBtn.disabled = true;
      if (els.testChannelBtn) els.testChannelBtn.disabled = true;
      if (els.openVideoSyncBtn) els.openVideoSyncBtn.disabled = true;
      if (els.hideChannelBtn) els.hideChannelBtn.disabled = true;
      if (els.worksForMeBtn) els.worksForMeBtn.disabled = true;
      if (els.channelTestStatus) els.channelTestStatus.textContent = 'No stream tested.';
      renderAlternativeControls();
      renderEpgMatchControls();
      renderProfileControls();
      renderDiagnostics();
      return;
    }
    const key = channelKey(channel);
    const display = effectiveChannel(channel);
    const guide = nowNextForChannel(channel);
    const profile = channelProfile(channel);
    const alternatives = orderedChannelAlternatives(channel);
    const preferredAlternative = profile.preferredAlternativeUrl
      ? alternatives.find((entry) => clean(entry.url) === clean(profile.preferredAlternativeUrl))
      : null;
    const laterToday = laterTodayForChannel(channel, 3)
      .map((program) => formatProgramRange(program) + ' ' + program.title)
      .join(' / ');
    els.channelDetails.className = 'channel-details';
    els.channelDetails.innerHTML = '';
    [
      ['Name', display.name],
      ['Country', formatCountryName(display.country)],
      ['Category', display.category || '-'],
      ['Language', display.language || '-'],
      ['Now', guide.current ? formatProgramRange(guide.current) + ' ' + guide.current.title : '-'],
      ['Next', guide.next ? formatProgramRange(guide.next) + ' ' + guide.next.title : '-'],
      ['Later today', laterToday || '-'],
      ['Source', channel.sourceName || '-'],
      ['EPG match', epgMatchSummary(channel)],
      ['EPG quality', state.epg.programCount ? (epgMatchQuality(channel).label + ': ' + epgMatchQuality(channel).detail) : '-'],
      ['EPG verified', epgVerificationSummary(channel)],
      ['EPG coverage', epgCoverageSummary(channel)],
      ['Metadata from', profile.metadataSourceName ? profile.metadataSourceName + (profile.metadataImportedAt ? ' at ' + formatDateTime(profile.metadataImportedAt) : '') : '-'],
      ['Alternatives', alternatives.length > 1 ? alternatives.map((entry) => clean(entry.sourceName) || clean(entry.url)).join(' / ') : '-'],
      ['Preferred URL', preferredAlternative ? (preferredAlternative.sourceName || preferredAlternative.url) : '-'],
      ['Health', channelHealthSummary(profile)],
      ['Quality score', String(profile.healthScore || 0) + ' / failures ' + String(profile.failureCount || 0)],
      ['Last tested', profile.lastTest && profile.lastTest.testedAt ? formatDateTime(profile.lastTest.testedAt) + ' - ' + (profile.lastTest.label || '-') : '-'],
      ['Last worked', profile.lastWorkedAt ? formatDateTime(profile.lastWorkedAt) : '-'],
      ['URL', channel.url]
    ].forEach(([label, value], index) => {
      const div = document.createElement('div');
      div.textContent = label + ': ' + value;
      if (index === 0) {
        div.innerHTML = '';
        const strong = document.createElement('strong');
        strong.textContent = value;
        div.appendChild(strong);
      }
      els.channelDetails.appendChild(div);
    });
    if (els.favoriteBtn) {
      els.favoriteBtn.disabled = false;
      els.favoriteBtn.textContent = state.favorites[key] ? 'Remove favorite' : 'Add favorite';
    }
    if (els.openUrlBtn) els.openUrlBtn.disabled = false;
    if (els.copyUrlBtn) els.copyUrlBtn.disabled = false;
    if (els.testChannelBtn) els.testChannelBtn.disabled = false;
    if (els.openVideoSyncBtn) els.openVideoSyncBtn.disabled = false;
    if (els.hideChannelBtn) {
      els.hideChannelBtn.disabled = false;
      els.hideChannelBtn.textContent = profile.hidden ? 'Unhide' : 'Hide';
    }
    if (els.worksForMeBtn) {
      els.worksForMeBtn.disabled = false;
      els.worksForMeBtn.textContent = profile.working && !profile.dead ? 'Works for me' : 'Mark works';
    }
    if (els.channelTestStatus && profile.lastTest && profile.lastTest.testedAt) {
      els.channelTestStatus.textContent = (profile.lastTest.ok ? 'Last OK: ' : 'Last problem: ')
        + (profile.lastTest.label || '-')
        + ' at ' + formatDateTime(profile.lastTest.testedAt);
    } else if (els.channelTestStatus) {
      els.channelTestStatus.textContent = 'No stream tested.';
    }
    renderAlternativeControls();
    renderEpgMatchControls();
    renderProfileControls();
    renderDiagnostics();
  }

  function selectedAlternativeEntry(channel) {
    if (!channel || !els.alternativeSelect) return null;
    const value = clean(els.alternativeSelect.value);
    const alternatives = orderedChannelAlternatives(channel);
    return alternatives.find((entry) => entry.key === value) || alternatives[0] || null;
  }

  function renderAlternativeControls() {
    const channel = selectedChannel();
    const alternatives = channel ? orderedChannelAlternatives(channel) : [];
    const hasAlternatives = alternatives.length > 1;
    if (els.alternativePanel) els.alternativePanel.classList.toggle('hidden', !hasAlternatives);
    if (!hasAlternatives) {
      if (els.alternativeSelect) {
        els.alternativeSelect.innerHTML = '';
        els.alternativeSelect.disabled = true;
      }
      [els.pinAlternativeBtn, els.testAlternativeBtn, els.testAllAlternativesBtn].forEach((button) => {
        if (button) button.disabled = true;
      });
      if (els.alternativeStatus) els.alternativeStatus.textContent = 'No alternate sources for this channel.';
      return;
    }
    const profile = channelProfile(channel);
    const preferredUrl = clean(profile.preferredAlternativeUrl);
    const selectedKey = (alternatives.find((entry) => clean(entry.url) === preferredUrl) || alternatives[0]).key;
    if (els.alternativeSelect && document.activeElement !== els.alternativeSelect) {
      els.alternativeSelect.innerHTML = '';
      alternatives.forEach((entry, index) => {
        const option = document.createElement('option');
        option.value = entry.key;
        option.textContent = (index + 1) + '. ' + alternativeLabel(channel, entry);
        option.selected = entry.key === selectedKey;
        els.alternativeSelect.appendChild(option);
      });
      els.alternativeSelect.disabled = false;
    }
    [els.pinAlternativeBtn, els.testAlternativeBtn, els.testAllAlternativesBtn].forEach((button) => {
      if (button) button.disabled = false;
    });
    if (els.alternativeStatus) {
      const preferred = alternatives.find((entry) => clean(entry.url) === preferredUrl) || alternatives[0];
      els.alternativeStatus.textContent = alternatives.length + ' source option(s). Preferred: ' + (preferred.sourceName || preferred.url || '-');
    }
  }

  function epgChannelLabel(id) {
    const names = state.epg.channelNames && state.epg.channelNames[id];
    const title = Array.isArray(names) && names.length ? names.join(' / ') : id;
    const count = Array.isArray(state.epg.programsByChannel && state.epg.programsByChannel[id])
      ? state.epg.programsByChannel[id].length
      : 0;
    return title + ' (' + id + ', ' + count + ' program' + (count === 1 ? '' : 's') + ')';
  }

  function epgMatchSummary(channel) {
    if (!channel || !state.epg.programCount) return '-';
    const profile = channelProfile(channel);
    if (isEpgMatchVerified(channel)) return 'Verified: ' + epgChannelLabel(profile.epgVerifiedChannelId);
    if (profile.epgChannelId) return 'Pinned: ' + epgChannelLabel(profile.epgChannelId);
    const ids = epgChannelIdsFor(channel);
    return ids.length ? 'Auto: ' + epgChannelLabel(ids[0]) : 'No match';
  }

  function epgChannelOptions() {
    return Object.keys(state.epg.programsByChannel || {})
      .filter((id) => Array.isArray(state.epg.programsByChannel[id]) && state.epg.programsByChannel[id].length)
      .map((id) => ({ id, label: epgChannelLabel(id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  function renderEpgMatchControls() {
    const channel = selectedChannel();
    const hasGuide = !!(state.epg && state.epg.programCount);
    const visible = !!(channel && hasGuide);
    if (els.epgMatchPanel) els.epgMatchPanel.classList.toggle('hidden', !visible);
    if (!visible) {
      if (els.epgChannelSelect) {
        els.epgChannelSelect.innerHTML = '';
        els.epgChannelSelect.disabled = true;
      }
      [els.bestEpgMatchBtn, els.pinEpgMatchBtn, els.verifyEpgMatchBtn, els.autoEpgMatchBtn].forEach((button) => {
        if (button) button.disabled = true;
      });
      if (els.epgMatchStatus) els.epgMatchStatus.textContent = hasGuide ? 'Select a channel to edit EPG matching.' : 'Load XMLTV before editing EPG matches.';
      return;
    }
    const profile = channelProfile(channel);
    const autoIds = epgChannelIdsFor(channel, { ignoreOverride: true }).filter(Boolean);
    const quality = epgMatchQuality(channel);
    const best = bestEpgMatchCandidate(channel);
    const selected = profile.epgChannelId || autoIds[0] || '';
    if (els.epgChannelSelect && document.activeElement !== els.epgChannelSelect) {
      els.epgChannelSelect.innerHTML = '';
      const auto = document.createElement('option');
      auto.value = '';
      auto.textContent = autoIds.length ? 'Auto: ' + epgChannelLabel(autoIds[0]) : 'Auto: no match';
      if (!profile.epgChannelId) auto.selected = true;
      els.epgChannelSelect.appendChild(auto);
      epgChannelOptions().forEach((entry) => {
        const option = document.createElement('option');
        option.value = entry.id;
        const score = epgChannelScore(channel, entry.id);
        option.textContent = score ? (entry.label + ' / score ' + score) : entry.label;
        if (entry.id === selected) option.selected = true;
        els.epgChannelSelect.appendChild(option);
      });
      els.epgChannelSelect.disabled = false;
    }
    [els.pinEpgMatchBtn, els.autoEpgMatchBtn].forEach((button) => {
      if (button) button.disabled = false;
    });
    if (els.bestEpgMatchBtn) els.bestEpgMatchBtn.disabled = !best;
    if (els.verifyEpgMatchBtn) {
      const activeId = activeEpgChannelId(channel);
      const programs = activeId && Array.isArray(state.epg.programsByChannel && state.epg.programsByChannel[activeId])
        ? state.epg.programsByChannel[activeId]
        : [];
      els.verifyEpgMatchBtn.disabled = !activeId || !programs.length;
      els.verifyEpgMatchBtn.textContent = isEpgMatchVerified(channel, activeId) ? 'Verified' : 'Mark verified';
    }
    if (els.epgMatchStatus) {
      const activeId = activeEpgChannelId(channel);
      const verified = isEpgMatchVerified(channel, activeId);
      const base = verified
        ? 'Verified ' + epgChannelLabel(activeId) + '.'
        : profile.epgChannelId
        ? 'Pinned to ' + epgChannelLabel(profile.epgChannelId) + '.'
        : (autoIds.length ? 'Using automatic match: ' + epgChannelLabel(autoIds[0]) + '.' : 'No automatic match.');
      const suggestion = best ? ' Best suggestion: ' + best.label + ' / score ' + best.score + '.' : '';
      els.epgMatchStatus.textContent = base + ' ' + quality.label + ': ' + quality.detail + '.' + suggestion;
    }
  }

  function selectBestEpgMatch() {
    const channel = selectedChannel();
    const best = bestEpgMatchCandidate(channel);
    if (!channel || !best || !els.epgChannelSelect) return;
    els.epgChannelSelect.value = best.id;
    if (els.epgMatchStatus) {
      els.epgMatchStatus.textContent = 'Selected best suggestion: ' + best.label + ' / score ' + best.score + '. Press Pin EPG match to save it.';
    }
  }

  function pinSelectedEpgMatch() {
    const channel = selectedChannel();
    if (!channel || !els.epgChannelSelect) return;
    const id = clean(els.epgChannelSelect.value);
    if (!id) {
      clearEpgMatch();
      return;
    }
    updateChannelProfile(channel, { epgChannelId: id });
    saveSettings();
    renderAll();
    log('Pinned EPG match for ' + effectiveChannel(channel).name + ': ' + epgChannelLabel(id) + '.');
  }

  function markSelectedEpgMatchVerified() {
    const channel = selectedChannel();
    if (!channel) return;
    const id = clean(els.epgChannelSelect && els.epgChannelSelect.value) || activeEpgChannelId(channel);
    if (!id) return;
    const programs = Array.isArray(state.epg.programsByChannel && state.epg.programsByChannel[id])
      ? state.epg.programsByChannel[id]
      : [];
    if (!programs.length) return;
    updateChannelProfile(channel, {
      epgChannelId: id,
      epgVerifiedChannelId: id,
      epgVerifiedAt: Date.now()
    });
    saveSettings();
    renderAll();
    log('Verified EPG match for ' + effectiveChannel(channel).name + ': ' + epgChannelLabel(id) + '.');
  }

  function clearEpgMatch() {
    const channel = selectedChannel();
    if (!channel) return;
    updateChannelProfile(channel, { epgChannelId: '', epgVerifiedChannelId: '', epgVerifiedAt: 0 });
    saveSettings();
    renderAll();
    log('Reset EPG match for ' + effectiveChannel(channel).name + ' to auto.');
  }

  function trackName(track, fallback) {
    const raw = track || {};
    return clean(raw.name || raw.label || raw.lang || raw.language || raw.groupId || fallback || 'Track');
  }

  function audioTrackOptions() {
    const options = [{ value: 'auto', label: 'Auto / default' }];
    if (state.hls && Array.isArray(state.hls.audioTracks) && state.hls.audioTracks.length) {
      state.hls.audioTracks.forEach((track, index) => {
        options.push({
          value: 'hls:' + index,
          label: trackName(track, 'Audio ' + (index + 1))
        });
      });
      return options;
    }
    const video = els.video;
    const tracks = video && video.audioTracks;
    if (tracks && typeof tracks.length === 'number') {
      Array.prototype.forEach.call(tracks, (track, index) => {
        options.push({
          value: 'native:' + index,
          label: trackName(track, 'Audio ' + (index + 1))
        });
      });
    }
    return options;
  }

  function subtitleTrackOptions() {
    const options = [
      { value: 'off', label: 'Off' },
      { value: 'auto', label: 'Auto / default' }
    ];
    if (state.hls && Array.isArray(state.hls.subtitleTracks) && state.hls.subtitleTracks.length) {
      state.hls.subtitleTracks.forEach((track, index) => {
        options.push({
          value: 'hls:' + index,
          label: trackName(track, 'Subtitle ' + (index + 1))
        });
      });
      return options;
    }
    const video = els.video;
    const tracks = video && video.textTracks;
    if (tracks && typeof tracks.length === 'number') {
      Array.prototype.forEach.call(tracks, (track, index) => {
        options.push({
          value: 'native:' + index,
          label: trackName(track, 'Subtitle ' + (index + 1))
        });
      });
    }
    return options;
  }

  function renderOptionList(select, options, selected) {
    if (!select) return;
    const current = clean(selected);
    select.innerHTML = '';
    options.forEach((option) => {
      const element = document.createElement('option');
      element.value = option.value;
      element.textContent = option.label;
      if (option.value === current) element.selected = true;
      select.appendChild(element);
    });
    if (current && !options.some((option) => option.value === current)) {
      const missing = document.createElement('option');
      missing.value = current;
      missing.textContent = current + ' (waiting)';
      missing.selected = true;
      select.appendChild(missing);
    }
  }

  function applyVideoPresentation(profile) {
    if (!els.video) return;
    const mode = normalizeAspectMode(profile && profile.aspectMode);
    const zoom = Math.max(50, Math.min(200, Math.round(Number(profile && profile.zoomPercent) || 100)));
    els.video.style.objectFit = mode;
    els.video.style.transform = zoom === 100 ? '' : 'scale(' + (zoom / 100).toFixed(2) + ')';
    els.video.style.transformOrigin = 'center center';
    els.video.classList.toggle('deinterlace-hint', !!(profile && profile.deinterlaceHint));
  }

  function renderProfileControls() {
    const channel = selectedChannel();
    const disabled = !channel;
    const profile = channelProfile(channel);
    if (els.channelProfileInput) {
      els.channelProfileInput.disabled = disabled;
    }
    if (els.addChannelProfileBtn) {
      els.addChannelProfileBtn.disabled = disabled;
    }
    if (els.channelProfileList) {
      els.channelProfileList.innerHTML = '';
      if (disabled) {
        const empty = document.createElement('span');
        empty.className = 'hint';
        empty.textContent = 'Select a channel to add profiles.';
        els.channelProfileList.appendChild(empty);
      } else if (!profile.profileTags.length) {
        const empty = document.createElement('span');
        empty.className = 'hint';
        empty.textContent = 'No manual profiles on this channel.';
        els.channelProfileList.appendChild(empty);
      } else {
        profile.profileTags.forEach((tag) => {
          const chip = document.createElement('span');
          chip.className = 'profile-chip';
          const label = document.createElement('span');
          label.textContent = profileTagLabel(tag);
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.textContent = 'x';
          remove.title = 'Remove profile';
          remove.addEventListener('click', () => removeChannelProfileTag(tag));
          chip.appendChild(label);
          chip.appendChild(remove);
          els.channelProfileList.appendChild(chip);
        });
      }
    }
    if (els.audioTrackSelect) {
      renderOptionList(els.audioTrackSelect, audioTrackOptions(), profile.audioTrack);
      els.audioTrackSelect.disabled = disabled;
    }
    if (els.subtitleTrackSelect) {
      renderOptionList(els.subtitleTrackSelect, subtitleTrackOptions(), profile.subtitleTrack);
      els.subtitleTrackSelect.disabled = disabled;
    }
    if (els.aspectModeSelect) {
      els.aspectModeSelect.value = normalizeAspectMode(profile.aspectMode);
      els.aspectModeSelect.disabled = disabled;
    }
    if (els.zoomInput) {
      els.zoomInput.value = String(Math.max(50, Math.min(200, Number(profile.zoomPercent) || 100)));
      els.zoomInput.disabled = disabled;
    }
    if (els.zoomLabel) els.zoomLabel.textContent = String(Math.max(50, Math.min(200, Number(profile.zoomPercent) || 100))) + '%';
    if (els.autoMuteOnLoadInput) {
      els.autoMuteOnLoadInput.checked = !!profile.autoMuteOnLoad;
      els.autoMuteOnLoadInput.disabled = disabled;
    }
    if (els.deinterlaceHintInput) {
      els.deinterlaceHintInput.checked = !!profile.deinterlaceHint;
      els.deinterlaceHintInput.disabled = disabled;
    }
    if (els.audioSyncEnabledInput) {
      els.audioSyncEnabledInput.checked = !!profile.audioSyncEnabled;
      els.audioSyncEnabledInput.disabled = disabled;
    }
    if (els.audioDelayInput) {
      els.audioDelayInput.value = String(profile.audioDelayMs || 0);
      els.audioDelayInput.disabled = disabled || !profile.audioSyncEnabled;
    }
    if (els.audioDelayLabel) els.audioDelayLabel.textContent = String(profile.audioDelayMs || 0) + ' ms';
    [els.audioDelayMinusBtn, els.audioDelayPlusBtn, els.audioDelayResetBtn].forEach((button) => {
      if (button) button.disabled = disabled || !profile.audioSyncEnabled;
    });
    if (els.liveSyncInput) {
      els.liveSyncInput.value = String(profile.liveSyncSeconds || 18);
      els.liveSyncInput.disabled = disabled;
    }
    if (els.syncNowBtn) els.syncNowBtn.disabled = disabled || !state.loadedChannelKey;
    if (els.liveEdgeBtn) els.liveEdgeBtn.disabled = disabled || !state.loadedChannelKey;
    if (els.audioSyncStatus) els.audioSyncStatus.textContent = disabled ? 'Select a channel to configure sync.' : state.audioSync.status;
    if (els.liveSyncStatus) {
      if (disabled) {
        els.liveSyncStatus.textContent = 'Select a channel to configure live resync.';
      } else if (profile.lastResyncAt) {
        els.liveSyncStatus.textContent = 'Last live resync ' + new Date(profile.lastResyncAt).toLocaleTimeString() + '.';
      } else {
        els.liveSyncStatus.textContent = state.liveSync.status;
      }
    }
    if (els.channelVolumeStatus) {
      if (disabled) {
        els.channelVolumeStatus.textContent = 'Select a channel to save per-channel volume.';
      } else if (Number.isFinite(Number(profile.volume))) {
        els.channelVolumeStatus.textContent = 'Saved volume for this channel: '
          + Math.round(Math.max(0, Math.min(1, Number(profile.volume))) * 100)
          + '%' + (profile.muted ? ' (muted)' : '') + '.';
      } else {
        els.channelVolumeStatus.textContent = 'This channel will remember volume after playback starts.';
      }
    }
    if (els.resetProfileBtn) els.resetProfileBtn.disabled = disabled;
  }

  function addChannelProfileTag() {
    const channel = selectedChannel();
    const tag = normalizeProfileTag(els.channelProfileInput && els.channelProfileInput.value);
    if (!channel || !tag) return;
    const profile = channelProfile(channel);
    const nextTags = Array.from(new Set(profile.profileTags.concat(tag))).slice(0, 16);
    updateChannelProfile(channel, { profileTags: nextTags });
    if (els.channelProfileInput) els.channelProfileInput.value = '';
    saveSettings();
    renderAll();
    log('Added profile ' + profileTagLabel(tag) + ' to ' + effectiveChannel(channel).name + '.');
  }

  function removeChannelProfileTag(tag) {
    const channel = selectedChannel();
    const normalized = normalizeProfileTag(tag);
    if (!channel || !normalized) return;
    const profile = channelProfile(channel);
    updateChannelProfile(channel, { profileTags: profile.profileTags.filter((entry) => entry !== normalized) });
    saveSettings();
    renderAll();
    log('Removed profile ' + profileTagLabel(normalized) + ' from ' + effectiveChannel(channel).name + '.');
  }

  function renderCompatibilityControls() {
    const channel = selectedChannel();
    const profile = channel ? channelProfile(channel) : null;
    const override = !!(profile && profile.playbackOverride);
    const settings = effectivePlaybackCompatibility(channel);
    if (els.compatOverrideInput) {
      els.compatOverrideInput.checked = override;
      els.compatOverrideInput.disabled = !channel;
    }
    if (els.compatPresetSelect) els.compatPresetSelect.value = settings.preset;
    if (els.playbackEngineSelect) els.playbackEngineSelect.value = settings.playbackEngine;
    if (els.lowLatencyInput) els.lowLatencyInput.checked = !!settings.lowLatencyMode;
    if (els.enableWorkerInput) els.enableWorkerInput.checked = !!settings.enableWorker;
    if (els.capLevelToPlayerSizeInput) els.capLevelToPlayerSizeInput.checked = !!settings.capLevelToPlayerSize;
    if (els.conservativeRecoveryInput) els.conservativeRecoveryInput.checked = !!settings.conservativeRecovery;
    if (els.allowPiPInput) els.allowPiPInput.checked = !!state.settings.allowPictureInPicture;
    if (els.maxBufferLengthInput) els.maxBufferLengthInput.value = String(settings.maxBufferLength);
    if (els.maxMaxBufferLengthInput) els.maxMaxBufferLengthInput.value = String(settings.maxMaxBufferLength);
    if (els.backBufferLengthInput) els.backBufferLengthInput.value = String(settings.backBufferLength);
    if (els.hlsLiveSyncInput) els.hlsLiveSyncInput.value = String(settings.liveSyncSeconds);
    if (els.hlsLiveMaxLatencyInput) els.hlsLiveMaxLatencyInput.value = String(settings.liveMaxLatencySeconds);
    if (els.resetCompatibilityBtn) els.resetCompatibilityBtn.textContent = override ? 'Reset to global' : 'Reset global';
    if (els.reloadWithCompatibilityBtn) els.reloadWithCompatibilityBtn.disabled = !loadedChannel();
    if (els.compatibilityStatus) {
      els.compatibilityStatus.textContent = (channel ? (override ? 'Saved on this channel. ' : 'Using global defaults until you change a playback control. ') : 'Editing global playback defaults. ')
        + formatCompatibilitySummary(settings) + ' - ' + formatBufferSummary(settings) + '. Reload channel to apply HLS buffer changes.';
    }
    setDiagnostic('compatibility', formatCompatibilitySummary(settings));
    setDiagnostic('buffer', formatBufferSummary(settings));
    renderPlaybackHelpControls();
    updatePlaybackUi();
  }

  function playbackProblemSummary(channel) {
    const profile = channel ? channelProfile(channel) : null;
    const diagnostic = clean(state.diagnostics.lastError && state.diagnostics.lastError !== '-' ? state.diagnostics.lastError : '');
    const lastTest = profile && profile.lastTest && !profile.lastTest.ok ? profile.lastTest : null;
    const type = clean(profile && profile.lastFailureType)
      || clean(lastTest && lastTest.type)
      || (diagnostic ? classifyPlaybackFailure({ message: diagnostic }) : '');
    const label = diagnostic || clean(lastTest && lastTest.label) || (type ? streamFailureLabel(type) : '');
    return { type, label };
  }

  function playbackSuggestionPatch(kind, channel) {
    switch (kind) {
      case 'native':
        return { playbackEngine: 'native' };
      case 'hlsjs':
        return { playbackEngine: 'hlsjs' };
      case 'stable':
        return Object.assign({ preset: 'stable' }, PLAYBACK_PRESETS.stable);
      case 'lowLatency':
        return Object.assign({ preset: 'lowLatency' }, PLAYBACK_PRESETS.lowLatency);
      case 'lastWorking': {
        const profile = channel ? channelProfile(channel) : null;
        return profile && profile.lastWorkingCompatibility ? profile.lastWorkingCompatibility : null;
      }
      default:
        return null;
    }
  }

  function renderPlaybackHelpControls() {
    const channel = selectedChannel() || loadedChannel();
    const disabled = !channel;
    const profile = channel ? channelProfile(channel) : null;
    const playbackChannel = channel ? preferredPlaybackChannel(channel) : null;
    const problem = playbackProblemSummary(channel);
    const isHls = !!(playbackChannel && isHlsUrl(playbackChannel.url));
    const hlsJsAvailable = !!(window.Hls && window.Hls.isSupported && window.Hls.isSupported());
    if (els.playbackHelpSummary) {
      if (disabled) {
        els.playbackHelpSummary.textContent = 'Select a channel to see playback suggestions.';
      } else {
        const working = profile && profile.lastWorkingCompatibility
          ? ' Last working: ' + formatCompatibilitySummary(profile.lastWorkingCompatibility)
            + (profile.lastWorkingCompatibilityAt ? ' at ' + formatDateTime(profile.lastWorkingCompatibilityAt) : '') + '.'
          : '';
        if (problem.label) {
          els.playbackHelpSummary.textContent = 'Last issue: ' + streamFailureLabel(problem.type || 'offline') + ' - ' + problem.label
            + '. Try Native/HLS.js for HLS-engine issues, Stable for buffering, or Low latency for live delay.' + working;
        } else {
          els.playbackHelpSummary.textContent = 'No recent playback error. If a channel stutters, try Stable buffer. If live delay is high, try Low latency.' + working;
        }
      }
    }
    if (els.tryNativePlaybackBtn) els.tryNativePlaybackBtn.disabled = disabled;
    if (els.tryHlsJsPlaybackBtn) els.tryHlsJsPlaybackBtn.disabled = disabled || !isHls || !hlsJsAvailable;
    if (els.tryStablePlaybackBtn) els.tryStablePlaybackBtn.disabled = disabled;
    if (els.tryLowLatencyPlaybackBtn) els.tryLowLatencyPlaybackBtn.disabled = disabled;
    if (els.tryLastWorkingPlaybackBtn) els.tryLastWorkingPlaybackBtn.disabled = disabled || !(profile && profile.lastWorkingCompatibility);
  }

  function applyPlaybackSuggestion(kind) {
    const channel = selectedChannel() || loadedChannel();
    if (!channel) return;
    const patch = playbackSuggestionPatch(kind, channel);
    if (!patch) return;
    updatePlaybackCompatibility(channel, patch);
    saveSettings();
    renderCompatibilityControls();
    renderDiagnostics();
    log('Applied playback suggestion for ' + effectiveChannel(channel).name + ': ' + formatCompatibilitySummary(effectivePlaybackCompatibility(channel)) + '.');
    loadChannel(channel).catch((error) => {
      log('Playback suggestion reload failed: ' + String(error && error.message || 'unknown error'), 'error');
    });
  }

  function setDiagnostic(key, value) {
    state.diagnostics[key] = clean(value) || '-';
  }

  function renderDiagnostics() {
    if (!els.diagnosticsList) return;
    const audioCount = Math.max(0, audioTrackOptions().length - 1);
    const subtitleCount = Math.max(0, subtitleTrackOptions().length - 2);
    setDiagnostic('tracks', audioCount + ' audio / ' + subtitleCount + ' subtitle');
    els.diagnosticsList.innerHTML = '';
    [
      ['Playback', state.diagnostics.playback],
      ['Tracks', state.diagnostics.tracks],
      ['Web Audio', state.diagnostics.webAudio],
      ['Compatibility', state.diagnostics.compatibility],
      ['Buffer', state.diagnostics.buffer],
      ['Live window', state.diagnostics.liveWindow],
      ['Media Session', state.diagnostics.mediaSession],
      ['Last error', state.diagnostics.lastError]
    ].forEach(([label, value]) => {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value || '-';
      els.diagnosticsList.appendChild(dt);
      els.diagnosticsList.appendChild(dd);
    });
    renderPlaybackHelpControls();
  }

  function applySelectedAudioTrack(profile) {
    const value = clean(profile && profile.audioTrack) || 'auto';
    if (value === 'auto') return;
    const match = value.match(/^(hls|native):(\d+)$/);
    if (!match) return;
    const index = Number(match[2]);
    if (match[1] === 'hls' && state.hls && Array.isArray(state.hls.audioTracks) && index < state.hls.audioTracks.length) {
      state.hls.audioTrack = index;
      return;
    }
    const tracks = els.video && els.video.audioTracks;
    if (tracks && tracks[index]) {
      Array.prototype.forEach.call(tracks, (track, trackIndex) => {
        track.enabled = trackIndex === index;
      });
    }
  }

  function applySelectedSubtitleTrack(profile) {
    const value = clean(profile && profile.subtitleTrack) || 'off';
    if (state.hls) {
      if (value === 'off') {
        state.hls.subtitleDisplay = false;
        state.hls.subtitleTrack = -1;
      } else if (value === 'auto') {
        state.hls.subtitleDisplay = true;
      } else {
        const match = value.match(/^hls:(\d+)$/);
        if (match) {
          state.hls.subtitleDisplay = true;
          state.hls.subtitleTrack = Number(match[1]);
        }
      }
    }
    const tracks = els.video && els.video.textTracks;
    if (tracks && typeof tracks.length === 'number') {
      Array.prototype.forEach.call(tracks, (track, index) => {
        const ownValue = 'native:' + index;
        track.mode = (value !== 'off' && (value === 'auto' ? index === 0 : ownValue === value)) ? 'showing' : 'disabled';
      });
    }
  }

  function ensureAudioSyncGraph() {
    const video = els.video;
    if (!video) return false;
    if (state.audioSync.graphReady) return true;
    if (state.audioSync.graphFailed) return false;
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) throw new Error('Web Audio is not available in this browser.');
      const context = state.audioSync.context || new AudioContextClass();
      const source = state.audioSync.source || context.createMediaElementSource(video);
      const delayNode = state.audioSync.delayNode || context.createDelay(1);
      const gainNode = state.audioSync.gainNode || context.createGain();
      try { source.disconnect(); } catch (error) {}
      try { delayNode.disconnect(); } catch (error) {}
      try { gainNode.disconnect(); } catch (error) {}
      source.connect(delayNode);
      delayNode.connect(gainNode);
      gainNode.connect(context.destination);
      state.audioSync.context = context;
      state.audioSync.source = source;
      state.audioSync.delayNode = delayNode;
      state.audioSync.gainNode = gainNode;
      state.audioSync.graphReady = true;
      state.audioSync.status = 'Audio sync graph active.';
      setDiagnostic('webAudio', 'Available');
      return true;
    } catch (error) {
      state.audioSync.graphFailed = true;
      state.audioSync.status = 'Audio sync not available: ' + String(error && error.message || 'browser/CORS limitation');
      setDiagnostic('webAudio', 'Unavailable');
      setDiagnostic('lastError', state.audioSync.status);
      return false;
    }
  }

  function applyAudioSync(profile) {
    const enabled = !!(profile && profile.audioSyncEnabled);
    const delayMs = Math.max(-500, Math.min(500, Number(profile && profile.audioDelayMs) || 0));
    if (!enabled) {
      state.audioSync.status = 'Audio sync off for this channel.';
      if (state.audioSync.delayNode) state.audioSync.delayNode.delayTime.value = 0;
      setDiagnostic('webAudio', state.audioSync.graphReady ? 'Available, off' : '-');
      renderProfileControls();
      renderDiagnostics();
      return;
    }
    if (!ensureAudioSyncGraph()) {
      renderProfileControls();
      renderDiagnostics();
      return;
    }
    const context = state.audioSync.context;
    if (context && context.state === 'suspended') {
      context.resume().catch(() => {});
    }
    if (state.audioSync.delayNode) {
      state.audioSync.delayNode.delayTime.value = Math.max(0, delayMs) / 1000;
    }
    if (delayMs < 0) {
      state.audioSync.status = 'Saved ' + delayMs + ' ms. Browsers cannot play audio before the stream; use this as Video Sync/profile hint.';
      setDiagnostic('webAudio', 'Positive delay only');
    } else {
      state.audioSync.status = delayMs ? ('Delaying audio by ' + delayMs + ' ms for this channel.') : 'Audio sync active at 0 ms.';
      setDiagnostic('webAudio', 'Delay ' + Math.max(0, delayMs) + ' ms');
    }
    renderProfileControls();
    renderDiagnostics();
  }

  function applyChannelProfile(channel) {
    const profile = channelProfile(channel);
    if (els.video && Number.isFinite(Number(profile.volume))) {
      els.video.volume = Math.max(0, Math.min(1, Number(profile.volume)));
    }
    if (els.video && typeof profile.muted === 'boolean') els.video.muted = profile.muted;
    if (els.video && state.autoMutedChannelKey && state.autoMutedChannelKey === channelKey(channel)) {
      els.video.muted = true;
      state.autoMutedChannelKey = '';
    }
    applyVideoPresentation(profile);
    applySelectedAudioTrack(profile);
    applySelectedSubtitleTrack(profile);
    applyAudioSync(profile);
    renderCompatibilityControls();
    renderDiagnostics();
    updatePlaybackUi();
  }

  function renderRecent() {
    if (!els.recentList) return;
    els.recentList.innerHTML = '';
    if (!state.recent.length) {
      const empty = document.createElement('div');
      empty.className = 'channel-details empty';
      empty.textContent = 'No recent channels.';
      els.recentList.appendChild(empty);
      return;
    }
    state.recent.forEach((entry) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'recent-row';
      const title = document.createElement('div');
      title.className = 'recent-title';
      title.textContent = entry.name || 'Channel';
      const meta = document.createElement('div');
      meta.className = 'recent-meta';
      meta.textContent = [formatCountryName(entry.country), entry.sourceName].filter(Boolean).join(' / ');
      row.appendChild(title);
      row.appendChild(meta);
      row.addEventListener('click', () => {
        const channel = state.channels.find((candidate) => channelKey(candidate) === entry.key) || null;
        if (channel) {
          if (sourceUsesCountryFilter() && els.categorySelect) els.categorySelect.value = channel.country || '';
          state.selectedChannelKey = entry.key;
          loadChannel(channel).catch(() => {});
        } else if (entry.url) {
          loadChannel(Object.assign({}, entry, { sourceId: entry.sourceId || 'recent' })).catch(() => {});
        }
      });
      els.recentList.appendChild(row);
    });
  }

  function renderAll() {
    const countryFilter = sourceUsesCountryFilter();
    renderSources();
    renderImportPreview();
    renderEpgStatus();
    renderReminderStatus();
    if (els.categoryFilterLabel) els.categoryFilterLabel.textContent = countryFilter ? 'Country' : 'Category';
    renderSelectOptions(
      els.categorySelect,
      state.categories,
      clean(els.categorySelect && els.categorySelect.value) || clean(state.settings.category),
      countryFilter ? 'All countries' : 'All categories',
      countryFilter ? formatCountryName : null
    );
    renderSelectOptions(els.languageSelect, state.languages, clean(els.languageSelect && els.languageSelect.value) || clean(state.settings.language), 'All languages');
    renderProfileFilterOptions();
    const guideView = state.settings.epgView === 'guide';
    if (els.channelsTabBtn) els.channelsTabBtn.classList.toggle('active', !guideView);
    if (els.guideTabBtn) els.guideTabBtn.classList.toggle('active', guideView);
    if (els.channelList) els.channelList.classList.toggle('hidden', guideView);
    if (els.guidePanel) els.guidePanel.classList.toggle('hidden', !guideView);
    if (guideView) {
      renderGuidePanel();
    } else {
      renderChannelList();
    }
    renderChannelDetails();
    if (guideView) renderGuideProgramDetails();
    renderBatchTestControls();
    renderProfileControls();
    renderCompatibilityControls();
    renderDiagnostics();
    renderRecent();
    applyFocusMode();
  }

  function settingsDialogIsOpen() {
    return !!(els.settingsDialog && !els.settingsDialog.classList.contains('hidden'));
  }

  function syncLayoutSettingsInputs() {
    if (els.wideLayoutInput) els.wideLayoutInput.checked = state.settings.wideLayout !== false;
    if (els.idleWorkspaceInput) els.idleWorkspaceInput.checked = state.settings.idleWorkspace !== false;
    if (els.showSourcePanelInput) els.showSourcePanelInput.checked = state.settings.showSourcePanel !== false;
    if (els.showDetailsPanelInput) els.showDetailsPanelInput.checked = state.settings.showDetailsPanel !== false;
    if (els.showDiagnosticsInput) els.showDiagnosticsInput.checked = state.settings.showDiagnostics !== false;
  }

  function applyLayoutPreferences() {
    if (!els.appShell) return;
    const idle = state.settings.idleWorkspace !== false && !state.loadedChannelKey && !state.loading;
    const sourceMenuOpen = state.openPanelMenu === 'source' && state.settings.showSourcePanel !== true;
    const detailsMenuOpen = state.openPanelMenu === 'details' && state.settings.showDetailsPanel !== true;
    els.appShell.classList.toggle('wide-layout', state.settings.wideLayout !== false);
    els.appShell.classList.toggle('idle-workspace', idle);
    els.appShell.classList.toggle('hide-source-panel', state.settings.showSourcePanel === false);
    els.appShell.classList.toggle('hide-details-panel', state.settings.showDetailsPanel === false);
    els.appShell.classList.toggle('hide-diagnostics', state.settings.showDiagnostics === false);
    els.appShell.classList.toggle('panel-menu-open', sourceMenuOpen || detailsMenuOpen);
    els.appShell.classList.toggle('source-panel-open', sourceMenuOpen);
    els.appShell.classList.toggle('details-panel-open', detailsMenuOpen);
    if (els.sourcesMenuBtn) els.sourcesMenuBtn.setAttribute('aria-expanded', sourceMenuOpen || state.settings.showSourcePanel === true ? 'true' : 'false');
    if (els.detailsMenuBtn) els.detailsMenuBtn.setAttribute('aria-expanded', detailsMenuOpen || state.settings.showDetailsPanel === true ? 'true' : 'false');
    if (els.settingsBtn) els.settingsBtn.setAttribute('aria-expanded', settingsDialogIsOpen() ? 'true' : 'false');
    if (idle && els.stageOverlay && els.stageOverlay.classList.contains('hidden')) {
      setOverlay('No channel loaded', 'Pick a channel from the browser.');
    }
  }

  function applyFocusMode() {
    const enabled = !!state.settings.focusMode;
    if (els.appShell) els.appShell.classList.toggle('tv-focus-mode', enabled);
    if (els.focusModeBtn) els.focusModeBtn.textContent = enabled ? 'Exit TV mode' : 'TV mode';
    applyLayoutPreferences();
  }

  function toggleFocusMode() {
    state.settings.focusMode = !state.settings.focusMode;
    applyFocusMode();
    saveSettings();
  }

  function setSettingsDialogOpen(open) {
    if (!els.settingsDialog) return;
    if (open) closePanelMenus();
    els.settingsDialog.classList.toggle('hidden', !open);
    syncLayoutSettingsInputs();
    applyLayoutPreferences();
    if (open && els.settingsCloseBtn) els.settingsCloseBtn.focus();
  }

  function closePanelMenus() {
    state.openPanelMenu = '';
    applyLayoutPreferences();
  }

  function togglePanelMenu(panel) {
    const next = state.openPanelMenu === panel ? '' : panel;
    state.openPanelMenu = next;
    if (next) setSettingsDialogOpen(false);
    applyLayoutPreferences();
  }

  function applyLayoutSettingsFromUi() {
    state.settings.wideLayout = els.wideLayoutInput ? !!els.wideLayoutInput.checked : state.settings.wideLayout !== false;
    state.settings.idleWorkspace = els.idleWorkspaceInput ? !!els.idleWorkspaceInput.checked : state.settings.idleWorkspace !== false;
    state.settings.showSourcePanel = els.showSourcePanelInput ? !!els.showSourcePanelInput.checked : state.settings.showSourcePanel === true;
    state.settings.showDetailsPanel = els.showDetailsPanelInput ? !!els.showDetailsPanelInput.checked : state.settings.showDetailsPanel === true;
    state.settings.showDiagnostics = els.showDiagnosticsInput ? !!els.showDiagnosticsInput.checked : state.settings.showDiagnostics !== false;
    if (state.settings.showSourcePanel === true && state.openPanelMenu === 'source') state.openPanelMenu = '';
    if (state.settings.showDetailsPanel === true && state.openPanelMenu === 'details') state.openPanelMenu = '';
    applyLayoutPreferences();
    saveSettings();
  }

  function resetLayoutSettings() {
    state.settings.wideLayout = true;
    state.settings.idleWorkspace = true;
    state.settings.sidePanelModeVersion = 2;
    state.settings.showSourcePanel = false;
    state.settings.showDetailsPanel = false;
    state.settings.showDiagnostics = true;
    state.openPanelMenu = '';
    syncLayoutSettingsInputs();
    applyLayoutPreferences();
    saveSettings();
    log('Reset layout settings.');
  }

  function destroyHls() {
    if (state.hls && typeof state.hls.destroy === 'function') {
      try {
        state.hls.destroy();
      } catch (error) {
        // Ignore cleanup errors.
      }
    }
    state.hls = null;
    if (state.mpegtsPlayer && typeof state.mpegtsPlayer.destroy === 'function') {
      try {
        state.mpegtsPlayer.destroy();
      } catch (error) {
        // Ignore cleanup errors.
      }
    }
    state.mpegtsPlayer = null;
    setDiagnostic('playback', '-');
  }

  function canUseMpegTsPlayer(channel) {
    if (!isMpegTsUrl(channel && channel.url) || !window.mpegts) return false;
    try {
      const features = typeof window.mpegts.getFeatureList === 'function'
        ? window.mpegts.getFeatureList()
        : null;
      return !!(features && features.mseLivePlayback && typeof window.mpegts.createPlayer === 'function');
    } catch (_error) {
      return false;
    }
  }

  function tryRecoverHlsFatalError(data, compatibility) {
    if (!compatibility || !compatibility.conservativeRecovery || !state.hls || !window.Hls || !window.Hls.ErrorTypes) return false;
    const type = data && data.type;
    if (type === window.Hls.ErrorTypes.MEDIA_ERROR && typeof state.hls.recoverMediaError === 'function') {
      state.hls.recoverMediaError();
      setDiagnostic('lastError', 'Recovered media error: ' + clean(data && data.details));
      log('Recovered HLS media error with conservative recovery.', 'warn');
      return true;
    }
    return false;
  }

  async function testStreamUrl(url) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);
    try {
      let response = await fetch(url, {
        method: 'HEAD',
        signal: controller.signal,
        cache: 'no-cache'
      });
      if (response.status === 405 || response.status === 501) {
        response = await fetch(url, {
          method: 'GET',
          headers: { Range: 'bytes=0-1023' },
          signal: controller.signal,
          cache: 'no-cache'
        });
      }
      if (response.ok || response.status === 206) {
        return classifyPlayableResponse(response, url);
      }
      return classifyHttpFailure(response);
    } catch (error) {
      return classifyFetchFailure(error);
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function testSelectedChannel() {
    const channel = selectedChannel();
    if (!channel || !channel.url) return;
    const playbackChannel = preferredPlaybackChannel(channel);
    if (els.channelTestStatus) els.channelTestStatus.textContent = 'Testing ' + channel.name + '...';
    if (els.testChannelBtn) els.testChannelBtn.disabled = true;
    try {
      const result = await testStreamUrl(playbackChannel.url);
      const text = (result.ok ? 'OK: ' : 'Problem: ') + result.label;
      if (els.channelTestStatus) els.channelTestStatus.textContent = text;
      applyStreamTestResult(playbackChannel, result);
      if (result.ok) {
        updateChannelProfile(channel, { preferredAlternativeUrl: playbackChannel.url });
        applyStreamTestResult(channel, result);
      }
      renderDiagnostics();
      saveSettings();
      renderChannelList();
      renderChannelDetails();
      log('Stream test for ' + channel.name + (playbackChannel.sourceName ? ' via ' + playbackChannel.sourceName : '') + ': ' + result.label, result.ok ? '' : 'warn');
    } finally {
      if (els.testChannelBtn) els.testChannelBtn.disabled = false;
    }
  }

  function batchTestLimit() {
    const raw = els.batchTestLimitInput ? els.batchTestLimitInput.value : DEFAULT_BATCH_TEST_LIMIT;
    return Math.max(1, Math.min(MAX_BATCH_TEST_LIMIT, Math.round(Number(raw) || DEFAULT_BATCH_TEST_LIMIT)));
  }

  function uniqueChannels(channels) {
    const seen = new Set();
    const result = [];
    (Array.isArray(channels) ? channels : []).forEach((channel) => {
      if (!channel || !clean(channel.url)) return;
      const key = channelKey(channel);
      if (seen.has(key)) return;
      seen.add(key);
      result.push(channel);
    });
    return result;
  }

  function batchTestCandidates(scope) {
    const selected = clean(scope || (els.batchTestScopeSelect && els.batchTestScopeSelect.value) || 'visible');
    if (selected === 'selected') {
      return uniqueChannels([selectedChannel()]).slice(0, 1);
    }
    if (selected === 'favorites') {
      return uniqueChannels(state.channels.filter((channel) => !!state.favorites[channelKey(channel)]))
        .slice(0, batchTestLimit());
    }
    return uniqueChannels(visibleChannels()).slice(0, batchTestLimit());
  }

  function batchScopeLabel(scope) {
    switch (clean(scope)) {
      case 'selected': return 'selected channel';
      case 'favorites': return 'favorites';
      default: return 'visible channels';
    }
  }

  function renderBatchTestControls() {
    const active = !!state.batchTest.active;
    if (els.batchTestLimitInput && !els.batchTestLimitInput.value) {
      els.batchTestLimitInput.value = String(DEFAULT_BATCH_TEST_LIMIT);
    }
    if (els.startBatchTestBtn) els.startBatchTestBtn.disabled = active || !state.channels.length;
    if (els.cancelBatchTestBtn) els.cancelBatchTestBtn.disabled = !active || !!state.batchTest.cancelRequested;
    if (!els.batchTestStatus) return;
    if (active) {
      const parts = [
        'Testing ' + state.batchTest.completed + '/' + state.batchTest.total,
        state.batchTest.ok + ' OK',
        state.batchTest.problems + ' problem' + (state.batchTest.problems === 1 ? '' : 's')
      ];
      if (state.batchTest.current) parts.push(state.batchTest.current);
      if (state.batchTest.cancelRequested) parts.push('stopping...');
      els.batchTestStatus.textContent = parts.join(' / ');
      return;
    }
    if (state.batchTest.total) {
      els.batchTestStatus.textContent = 'Last batch: ' + state.batchTest.completed + '/' + state.batchTest.total
        + ', ' + state.batchTest.ok + ' OK, ' + state.batchTest.problems + ' problem'
        + (state.batchTest.problems === 1 ? '' : 's') + '.';
      return;
    }
    els.batchTestStatus.textContent = 'Batch test checks selected, favorite, or visible channels with limited parallel requests.';
  }

  async function testBatchChannel(channel) {
    const playbackChannel = preferredPlaybackChannel(channel);
    const result = await testStreamUrl(playbackChannel.url);
    applyStreamTestResult(playbackChannel, result);
    if (result.ok) {
      updateChannelProfile(channel, { preferredAlternativeUrl: playbackChannel.url });
      applyStreamTestResult(channel, result);
    } else if (clean(playbackChannel.url) === clean(channel.url)) {
      applyStreamTestResult(channel, result);
    }
    return { channel, playbackChannel, result };
  }

  async function runBatchStreamTest() {
    if (state.batchTest.active) return;
    const scope = clean(els.batchTestScopeSelect && els.batchTestScopeSelect.value) || 'visible';
    const candidates = batchTestCandidates(scope);
    const runId = state.batchTest.runId + 1;
    state.batchTest = {
      active: true,
      cancelRequested: false,
      runId,
      scope,
      total: candidates.length,
      completed: 0,
      ok: 0,
      problems: 0,
      current: ''
    };
    renderBatchTestControls();
    if (!candidates.length) {
      state.batchTest.active = false;
      state.batchTest.current = 'No channels to test.';
      renderBatchTestControls();
      return;
    }
    const queue = candidates.slice();
    const workerCount = Math.min(BATCH_TEST_CONCURRENCY, queue.length);
    async function worker() {
      while (queue.length && state.batchTest.runId === runId && !state.batchTest.cancelRequested) {
        const channel = queue.shift();
        state.batchTest.current = effectiveChannel(channel).name;
        renderBatchTestControls();
        try {
          const tested = await testBatchChannel(channel);
          if (tested.result.ok) state.batchTest.ok += 1;
          else state.batchTest.problems += 1;
          log('Batch stream test for ' + effectiveChannel(channel).name + ': ' + tested.result.label, tested.result.ok ? '' : 'warn');
        } catch (error) {
          state.batchTest.problems += 1;
          recordChannelLoadFailure(channel, error);
          log('Batch stream test failed for ' + effectiveChannel(channel).name + ': ' + String(error && error.message || 'unknown error'), 'warn');
        } finally {
          state.batchTest.completed += 1;
          if (state.batchTest.completed % 5 === 0 || state.batchTest.completed === state.batchTest.total) {
            saveSettings();
            renderChannelList();
            renderChannelDetails();
          }
          renderBatchTestControls();
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    } finally {
      const cancelled = state.batchTest.cancelRequested;
      state.batchTest.active = false;
      state.batchTest.cancelRequested = false;
      state.batchTest.current = cancelled ? 'Stopped by user.' : 'Finished ' + batchScopeLabel(scope) + '.';
      saveSettings();
      renderChannelList();
      renderGuidePanel();
      renderChannelDetails();
      renderDiagnostics();
      renderBatchTestControls();
      log('Batch stream test ' + (cancelled ? 'stopped' : 'finished') + ': '
        + state.batchTest.ok + ' OK, ' + state.batchTest.problems + ' problem'
        + (state.batchTest.problems === 1 ? '' : 's') + ' across ' + state.batchTest.completed + ' channel'
        + (state.batchTest.completed === 1 ? '' : 's') + '.');
    }
  }

  function cancelBatchStreamTest() {
    if (!state.batchTest.active) return;
    state.batchTest.cancelRequested = true;
    renderBatchTestControls();
  }

  function pinSelectedAlternative() {
    const channel = selectedChannel();
    const alternative = selectedAlternativeEntry(channel);
    if (!channel || !alternative) return;
    updateChannelProfile(channel, { preferredAlternativeUrl: alternative.url });
    saveSettings();
    renderAlternativeControls();
    renderChannelDetails();
    log('Pinned source for ' + channel.name + ': ' + (alternative.sourceName || alternative.url) + '.');
  }

  async function testAlternative(channel, alternative) {
    const playbackChannel = channelFromAlternative(channel, alternative);
    const result = await testStreamUrl(playbackChannel.url);
    applyStreamTestResult(playbackChannel, result);
    return { alternative, playbackChannel, result };
  }

  async function testSelectedAlternative() {
    const channel = selectedChannel();
    const alternative = selectedAlternativeEntry(channel);
    if (!channel || !alternative) return;
    if (els.testAlternativeBtn) els.testAlternativeBtn.disabled = true;
    if (els.alternativeStatus) els.alternativeStatus.textContent = 'Testing ' + (alternative.sourceName || alternative.url) + '...';
    try {
      const tested = await testAlternative(channel, alternative);
      if (tested.result.ok) {
        updateChannelProfile(channel, { preferredAlternativeUrl: tested.playbackChannel.url });
        applyStreamTestResult(channel, tested.result);
      }
      saveSettings();
      renderChannelList();
      renderChannelDetails();
      log('Alternative test for ' + channel.name + ' via ' + (tested.playbackChannel.sourceName || tested.playbackChannel.url) + ': ' + tested.result.label, tested.result.ok ? '' : 'warn');
    } finally {
      if (els.testAlternativeBtn) els.testAlternativeBtn.disabled = false;
    }
  }

  async function testAllAlternatives() {
    const channel = selectedChannel();
    if (!channel) return;
    const alternatives = orderedChannelAlternatives(channel);
    if (alternatives.length < 2) return;
    [els.testAllAlternativesBtn, els.testAlternativeBtn, els.testChannelBtn].forEach((button) => {
      if (button) button.disabled = true;
    });
    let best = null;
    try {
      for (let index = 0; index < alternatives.length; index += 1) {
        const alternative = alternatives[index];
        if (els.alternativeStatus) els.alternativeStatus.textContent = 'Testing source ' + (index + 1) + ' of ' + alternatives.length + ': ' + (alternative.sourceName || alternative.url);
        const tested = await testAlternative(channel, alternative);
        if (tested.result.ok && (!best || alternativeScore(channel, tested.alternative) > alternativeScore(channel, best.alternative))) {
          best = tested;
        }
        renderChannelList();
        renderAlternativeControls();
      }
      if (best) {
        updateChannelProfile(channel, { preferredAlternativeUrl: best.playbackChannel.url });
        applyStreamTestResult(channel, best.result);
        log('Best source for ' + channel.name + ': ' + (best.playbackChannel.sourceName || best.playbackChannel.url) + '.');
      } else {
        log('No alternate source tested OK for ' + channel.name + '.', 'warn');
      }
      saveSettings();
      renderChannelDetails();
      if (els.alternativeStatus) {
        els.alternativeStatus.textContent = best
          ? 'Best source: ' + (best.playbackChannel.sourceName || best.playbackChannel.url)
          : 'No source option tested OK.';
      }
    } finally {
      [els.testAllAlternativesBtn, els.testAlternativeBtn, els.testChannelBtn].forEach((button) => {
        if (button) button.disabled = false;
      });
    }
  }

  function waitForVideoLoad(video, url, isCurrent) {
    return new Promise((resolve, reject) => {
      let done = false;
      let timer = 0;
      let cancelTimer = 0;
      function finish(ok, message) {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        window.clearInterval(cancelTimer);
        ['loadedmetadata', 'canplay', 'error', 'stalled', 'abort', 'vellumplaybackerror'].forEach((eventName) => {
          video.removeEventListener(eventName, onEvent);
        });
        if (ok) resolve(true);
        else reject(new Error(message || 'Video failed.'));
      }
      if (typeof isCurrent === 'function' && !isCurrent()) {
        finish(false, 'Video load cancelled.');
        return;
      }
      function onEvent(event) {
        if (event.type === 'loadedmetadata' || event.type === 'canplay') finish(true);
        else if (event.type === 'error') finish(false, 'Video error while loading ' + url);
        else if (event.type === 'abort') finish(false, 'Video load aborted.');
        else if (event.type === 'vellumplaybackerror') {
          finish(false, clean(event && event.detail) || 'Stream playback failed.');
        }
      }
      ['loadedmetadata', 'canplay', 'error', 'stalled', 'abort', 'vellumplaybackerror'].forEach((eventName) => {
        video.addEventListener(eventName, onEvent);
      });
      timer = window.setTimeout(() => finish(false, 'Timed out while loading channel.'), VIDEO_LOAD_TIMEOUT_MS);
      cancelTimer = window.setInterval(() => {
        if (typeof isCurrent === 'function' && !isCurrent()) finish(false, 'Video load cancelled.');
      }, 250);
    });
  }

  async function loadChannel(channel, options) {
    if (!channel || !channel.url) return;
    const loadOptions = options || {};
    const continuingLoadSeq = Number(loadOptions.loadSeq) || 0;
    if (!continuingLoadSeq) abortActiveChannelLoad();
    const loadSeq = continuingLoadSeq || ++state.channelLoadSeq;
    const loadIsCurrent = () => loadSeq === state.channelLoadSeq;
    const video = els.video;
    const baseChannel = loadOptions.baseChannel || channel;
    let playbackChannel = loadOptions.playbackChannel || preferredPlaybackChannel(baseChannel);
    let playbackUrl = playbackChannel.url;
    const triedAlternativeUrls = Array.isArray(loadOptions.triedAlternativeUrls) ? loadOptions.triedAlternativeUrls.slice() : [];
    let compatibility = effectivePlaybackCompatibility(baseChannel);
    let useHlsJs = false;
    let useMpegTsJs = false;
    let hlsStarted = false;
    state.selectedChannelKey = channelKey(baseChannel);
    setBusy(true, 'Loading');
    setOverlay('Loading channel', baseChannel.name);
    destroyHls();
    setDiagnostic('lastError', '-');
    renderChannelSelectionState();
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
      await yieldToBrowser();
      if (!loadIsCurrent()) return;
      if (loadOptions.playbackEngine) compatibility = Object.assign({}, compatibility, { playbackEngine: loadOptions.playbackEngine });
      playbackChannel = await resolvePlaybackChannelForCompatibility(baseChannel, playbackChannel, loadIsCurrent);
      if (!loadIsCurrent()) return;
      playbackChannel = preferSecureXcPlaybackChannel(playbackChannel, triedAlternativeUrls);
      playbackUrl = playbackChannel.url;
      if (!triedAlternativeUrls.map((url) => clean(url).toLowerCase()).includes(clean(playbackUrl).toLowerCase())) {
        triedAlternativeUrls.push(playbackUrl);
      }
      useHlsJs = shouldUseHlsJs(playbackChannel, compatibility, video);
      useMpegTsJs = canUseMpegTsPlayer(playbackChannel);
      setDiagnostic('compatibility', formatCompatibilitySummary(
        compatibility,
        useHlsJs ? 'HLS.js' : (useMpegTsJs ? 'MPEG-TS.js' : 'Native')
      ));
      setDiagnostic('buffer', formatBufferSummary(compatibility));
      if (useHlsJs) {
        setOverlay('Checking stream', baseChannel.name);
        const preflight = await preflightHlsManifest(playbackUrl, loadIsCurrent);
        if (preflight && preflight.warning) {
          setDiagnostic('lastError', preflight.warning);
          log(baseChannel.name + ': ' + preflight.warning, 'warn');
        }
        if (!loadIsCurrent()) return;
        await yieldToBrowser();
        setOverlay('Loading channel', baseChannel.name);
        const hlsConfig = hlsConfigForChannel(playbackChannel);
        setDiagnostic('playback', 'HLS.js');
        const hls = new window.Hls(hlsConfig);
        const hlsIsCurrent = () => loadIsCurrent() && state.hls === hls;
        state.hls = hls;
        hlsStarted = true;
        hls.loadSource(playbackUrl);
        hls.attachMedia(video);
        [
          window.Hls.Events.MANIFEST_PARSED,
          window.Hls.Events.AUDIO_TRACKS_UPDATED,
          window.Hls.Events.SUBTITLE_TRACKS_UPDATED,
          window.Hls.Events.AUDIO_TRACK_SWITCHED,
          window.Hls.Events.SUBTITLE_TRACK_SWITCH
        ].filter(Boolean).forEach((eventName) => {
          hls.on(eventName, () => {
            if (!hlsIsCurrent()) return;
            applyChannelProfile(baseChannel);
            renderChannelDetails();
          });
        });
        hls.on(window.Hls.Events.ERROR, (eventName, data) => {
          if (!hlsIsCurrent()) return;
          if (data && data.fatal) {
            if (tryRecoverHlsFatalError(data, compatibility)) {
              renderDiagnostics();
              return;
            }
            if (!loadOptions.fallbackAttempt && video && video.canPlayType && video.canPlayType('application/vnd.apple.mpegurl')) {
              log('HLS.js error for ' + baseChannel.name + '; retrying with native HLS.', 'warn');
              window.setTimeout(() => {
                if (!loadIsCurrent()) return;
                loadChannel(baseChannel, {
                  baseChannel,
                  playbackChannel,
                  playbackEngine: 'native',
                  fallbackAttempt: true,
                  loadSeq,
                  triedAlternativeUrls
                }).catch(() => {});
              }, 0);
              return;
            }
            const mixedContentMessage = mixedContentPlaybackMessage(playbackUrl);
            const hlsErrorMessage = mixedContentMessage || (
              'Direct HLS failed: ' + clean(data.details || 'provider network/CORS error')
            );
            setOverlay('HLS error', hlsErrorMessage, 'error');
            setDiagnostic('lastError', hlsErrorMessage);
            renderDiagnostics();
            log('HLS error: ' + hlsErrorMessage, 'error');
            try {
              video.dispatchEvent(new CustomEvent('vellumplaybackerror', {
                detail: hlsErrorMessage
              }));
            } catch (_error) {
              // The normal video timeout remains as a fallback.
            }
          }
        });
      } else if (useMpegTsJs) {
        setDiagnostic('playback', 'MPEG-TS.js');
        const mpegtsPlayer = window.mpegts.createPlayer({
          type: 'mpegts',
          isLive: true,
          url: playbackUrl
        }, {
          enableWorker: false,
          lazyLoad: false,
          autoCleanupSourceBuffer: true,
          liveBufferLatencyChasing: true
        });
        const mpegtsIsCurrent = () =>
          loadIsCurrent() && state.mpegtsPlayer === mpegtsPlayer;
        state.mpegtsPlayer = mpegtsPlayer;
        if (window.mpegts.Events && window.mpegts.Events.ERROR) {
          mpegtsPlayer.on(window.mpegts.Events.ERROR, (errorType, errorDetail) => {
            if (!mpegtsIsCurrent()) return;
            const mixedContentMessage = mixedContentPlaybackMessage(playbackUrl);
            const message = mixedContentMessage || (
              'Direct MPEG-TS failed: ' + clean(errorDetail || errorType || 'provider network/CORS error')
            );
            setOverlay('Stream error', message, 'error');
            setDiagnostic('lastError', message);
            renderDiagnostics();
            log(message, 'error');
            try {
              video.dispatchEvent(new CustomEvent('vellumplaybackerror', {
                detail: message
              }));
            } catch (_error) {
              // The normal video timeout remains as a fallback.
            }
          });
        }
        mpegtsPlayer.attachMediaElement(video);
        mpegtsPlayer.load();
      } else {
        setDiagnostic('playback', isHlsUrl(playbackUrl) ? 'Native HLS' : 'Native video');
        video.src = playbackUrl;
        video.load();
      }
      await waitForVideoLoad(video, playbackUrl, loadIsCurrent);
      if (!loadIsCurrent()) return;
      state.loadedChannelKey = channelKey(baseChannel);
      state.autoMutedChannelKey = channelProfile(baseChannel).autoMuteOnLoad ? state.loadedChannelKey : '';
      if (els.nowPlayingLabel) els.nowPlayingLabel.textContent = baseChannel.name;
      markChannelLoaded(playbackChannel);
      updateChannelProfile(baseChannel, {
        preferredAlternativeUrl: playbackUrl,
        lastWorkingCompatibility: compatibility,
        lastWorkingCompatibilityAt: Date.now()
      });
      markChannelLoaded(baseChannel);
      updateMediaSession(baseChannel);
      applyChannelProfile(baseChannel);
      setOverlay('', '');
      addRecent(baseChannel);
      saveSettings();
      renderAll();
      log('Loaded ' + baseChannel.name + (playbackChannel.sourceName ? ' via ' + playbackChannel.sourceName : '') + '.');
      try {
        await video.play();
      } catch (error) {
        log('Loaded channel; click Play if autoplay was blocked.', 'warn');
      }
    } catch (error) {
      if (!loadIsCurrent()) return;
      let message = mixedContentPlaybackMessage(playbackUrl)
        || String(error && error.message || 'Could not load channel.');
      if (!loadOptions.fallbackAttempt && isHlsUrl(playbackUrl) && triedAlternativeUrls.length <= MAX_CHANNEL_CONNECT_ATTEMPTS) {
        if (!useHlsJs && window.Hls && window.Hls.isSupported()) {
          log('Native HLS failed for ' + baseChannel.name + '; retrying with HLS.js.', 'warn');
          await loadChannel(baseChannel, {
            baseChannel,
            playbackChannel,
            playbackEngine: 'hlsjs',
            fallbackAttempt: true,
            loadSeq,
            triedAlternativeUrls
          });
          return;
        }
        if (useHlsJs && hlsStarted && video && video.canPlayType && video.canPlayType('application/vnd.apple.mpegurl')) {
          log('HLS.js failed for ' + baseChannel.name + '; retrying with native HLS.', 'warn');
          await loadChannel(baseChannel, {
            baseChannel,
            playbackChannel,
            playbackEngine: 'native',
            fallbackAttempt: true,
            loadSeq,
            triedAlternativeUrls
          });
          return;
        }
      }
      recordChannelLoadFailure(playbackChannel, error);
      const nextAlternative = triedAlternativeUrls.length < MAX_CHANNEL_CONNECT_ATTEMPTS
        ? nextFallbackAlternative(playbackChannel, triedAlternativeUrls)
        : null;
      if (nextAlternative) {
        const nextChannel = channelFromAlternative(baseChannel, nextAlternative);
        log('Trying alternate source for ' + baseChannel.name + ': ' + (nextChannel.sourceName || nextChannel.url) + '.', 'warn');
        await loadChannel(baseChannel, {
          baseChannel,
          playbackChannel: nextChannel,
          loadSeq,
          triedAlternativeUrls: triedAlternativeUrls.concat(nextChannel.url)
        });
        return;
      }
      message = xcHttpsUnavailableMessage(baseChannel) || message;
      setOverlay('Channel failed', message, 'error');
      setDiagnostic('lastError', message);
      recordChannelLoadFailure(baseChannel, error);
      renderDiagnostics();
      log(message, 'error');
    } finally {
      if (loadIsCurrent()) {
        setBusy(false);
        updatePlaybackUi();
      }
    }
  }

  function addRecent(channel) {
    const entry = {
      key: channelKey(channel),
      sourceId: channel.sourceId,
      sourceName: channel.sourceName,
      name: channel.name,
      country: channel.country,
      url: channel.url,
      logo: channel.logo,
      addedAt: Date.now()
    };
    state.recent = [entry].concat(state.recent.filter((item) => item.key !== entry.key)).slice(0, MAX_RECENTS);
  }

  function toggleFavorite() {
    const channel = selectedChannel();
    if (!channel) return;
    const key = channelKey(channel);
    if (state.favorites[key]) {
      delete state.favorites[key];
      log('Removed favorite: ' + channel.name + '.');
    } else {
      state.favorites[key] = {
        name: channel.name,
        country: channel.country,
        url: channel.url,
        sourceId: channel.sourceId,
        sourceName: channel.sourceName,
        logo: channel.logo,
        addedAt: Date.now()
      };
      log('Added favorite: ' + channel.name + '.');
    }
    saveSettings();
    renderAll();
  }

  function liveWindowSummary(video) {
    if (!video || !video.seekable || !video.seekable.length) return 'No seekable live window';
    const index = video.seekable.length - 1;
    try {
      const start = Number(video.seekable.start(index));
      const end = Number(video.seekable.end(index));
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 'No seekable live window';
      const span = Math.max(0, end - start);
      const behind = Math.max(0, end - (Number(video.currentTime) || 0));
      return 'Window ' + Math.round(span) + 's / behind live ' + Math.round(behind) + 's';
    } catch (error) {
      return 'No seekable live window';
    }
  }

  function updateLiveWindowDiagnostic() {
    setDiagnostic('liveWindow', liveWindowSummary(els.video));
  }

  function updateMediaSession(channel) {
    if (!('mediaSession' in navigator)) {
      setDiagnostic('mediaSession', 'Not available');
      return;
    }
    try {
      if (typeof MediaMetadata === 'function') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: channel && channel.name || 'Vellum IPTV',
          artist: channel && channel.sourceName || 'Vellum IPTV',
          album: channel && formatCountryName(channel.country) || ''
        });
      }
      if (typeof navigator.mediaSession.setActionHandler === 'function') {
        navigator.mediaSession.setActionHandler('play', () => {
          if (els.video) els.video.play().catch(() => {});
        });
        navigator.mediaSession.setActionHandler('pause', () => {
          if (els.video) els.video.pause();
        });
        navigator.mediaSession.setActionHandler('stop', stopVideo);
        navigator.mediaSession.setActionHandler('seekto', (details) => {
          if (els.video && details && Number.isFinite(Number(details.seekTime))) {
            els.video.currentTime = Number(details.seekTime);
          }
        });
      }
      setDiagnostic('mediaSession', 'Active');
    } catch (error) {
      setDiagnostic('mediaSession', 'Unavailable');
    }
  }

  function updatePlaybackUi() {
    const video = els.video;
    if (!video) return;
    if (els.playPauseBtn) els.playPauseBtn.textContent = video.paused ? 'Play' : 'Pause';
    if (els.overlayPlayPauseBtn) els.overlayPlayPauseBtn.textContent = video.paused ? 'Play' : 'Pause';
    if (els.muteBtn) els.muteBtn.textContent = video.muted ? 'Unmute' : 'Mute';
    if (els.overlayMuteBtn) els.overlayMuteBtn.textContent = video.muted ? 'Unmute' : 'Mute';
    if (els.volumeInput) els.volumeInput.value = String(Math.round(video.volume * 100));
    if (els.overlayNowPlayingLabel) els.overlayNowPlayingLabel.textContent = els.nowPlayingLabel ? els.nowPlayingLabel.textContent : 'No channel';
    if (els.overlayLiveEdgeBtn) els.overlayLiveEdgeBtn.disabled = !state.loadedChannelKey;
    updateLiveWindowDiagnostic();
    renderPiPControls();
  }

  function saveCurrentChannelVolume() {
    const channel = selectedChannel();
    const video = els.video;
    if (!channel || !video) return;
    updateChannelProfile(channel, {
      volume: Math.max(0, Math.min(1, Number(video.volume) || 0)),
      muted: !!video.muted
    });
  }

  function pictureInPictureSupported() {
    return !!(document.pictureInPictureEnabled && els.video && typeof els.video.requestPictureInPicture === 'function');
  }

  function renderPiPControls() {
    if (!els.pipBtn) return;
    const supported = pictureInPictureSupported();
    const allowed = !!state.settings.allowPictureInPicture;
    const active = document.pictureInPictureElement === els.video;
    els.pipBtn.textContent = active ? 'Exit PiP' : 'PiP';
    els.pipBtn.disabled = !supported || !allowed || !state.loadedChannelKey;
    if (!supported) {
      els.pipBtn.title = 'Picture-in-picture is not supported by this browser.';
    } else if (!allowed) {
      els.pipBtn.title = 'Enable picture-in-picture in Playback Compatibility first. It uses the same video element, not a second stream.';
    } else {
      els.pipBtn.title = 'Open this stream in browser picture-in-picture using the current video element.';
    }
  }

  async function togglePictureInPicture() {
    if (!pictureInPictureSupported()) {
      log('Picture-in-picture is not supported by this browser.', 'warn');
      return;
    }
    if (!state.settings.allowPictureInPicture) {
      log('Picture-in-picture is disabled. Enable it in Playback Compatibility first.', 'warn');
      return;
    }
    if (!state.loadedChannelKey) {
      log('Load a channel before using picture-in-picture.', 'warn');
      return;
    }
    try {
      if (document.pictureInPictureElement === els.video && typeof document.exitPictureInPicture === 'function') {
        await document.exitPictureInPicture();
      } else {
        await els.video.requestPictureInPicture();
      }
      renderPiPControls();
    } catch (error) {
      log('Picture-in-picture failed: ' + String(error && error.message || 'blocked by browser'), 'warn');
    }
  }

  function toggleFullscreen() {
    const target = els.videoStage || document.documentElement;
    if (!document.fullscreenElement && target.requestFullscreen) {
      target.requestFullscreen().catch((error) => {
        log('Fullscreen failed: ' + String(error && error.message || 'blocked by browser'), 'warn');
      });
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }

  function playPause() {
    const video = els.video;
    if (!video || !state.loadedChannelKey) return;
    if (video.paused) {
      video.play().catch((error) => {
        log(String(error && error.message || 'Playback blocked.'), 'warn');
      });
    } else {
      video.pause();
    }
    updatePlaybackUi();
  }

  function stopVideo() {
    const video = els.video;
    if (!video) return;
    state.channelLoadSeq += 1;
    abortActiveChannelLoad();
    destroyHls();
    video.pause();
    video.removeAttribute('src');
    video.load();
    try {
      video.currentTime = 0;
    } catch (error) {
      // Live streams may not support seeking.
    }
    state.loadedChannelKey = '';
    state.autoMutedChannelKey = '';
    setOverlay('No channel loaded', 'Select a country and channel.');
    setBusy(false);
    updatePlaybackUi();
  }

  function loadAdjacentChannel(delta) {
    const allVisible = visibleChannels();
    const favoriteOnly = !!(els.favoriteZapperInput && els.favoriteZapperInput.checked);
    const favoriteChannels = favoriteOnly ? allVisible.filter((channel) => state.favorites[channelKey(channel)]) : [];
    const channels = favoriteChannels.length ? favoriteChannels : allVisible;
    if (!channels.length) return;
    const currentKey = clean(state.selectedChannelKey || state.loadedChannelKey);
    let index = channels.findIndex((channel) => channelKey(channel) === currentKey);
    if (index < 0) index = delta > 0 ? -1 : 0;
    const nextIndex = Math.max(0, Math.min(channels.length - 1, index + delta));
    const channel = channels[nextIndex];
    if (!channel) return;
    state.selectedChannelKey = channelKey(channel);
    loadChannel(channel).catch((error) => {
      log('Channel change failed: ' + String(error && error.message || 'unknown error'), 'error');
    });
  }

  function shortcutTargetIsEditable(event) {
    const target = event && event.target;
    if (!target || !target.tagName) return false;
    const tag = target.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
  }

  function handleKeyboardShortcuts(event) {
    if (event && event.key === 'Escape' && settingsDialogIsOpen()) {
      event.preventDefault();
      setSettingsDialogOpen(false);
      return;
    }
    if (event && event.key === 'Escape' && state.openPanelMenu) {
      event.preventDefault();
      closePanelMenus();
      return;
    }
    if (!event || shortcutTargetIsEditable(event) || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      loadAdjacentChannel(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      loadAdjacentChannel(-1);
    } else if (event.key === ' ') {
      event.preventDefault();
      playPause();
    } else if (event.key && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      toggleFullscreen();
    }
  }

  function liveSyncTargetTime(video, profile) {
    if (!video || !video.seekable || !video.seekable.length) return null;
    const index = video.seekable.length - 1;
    let start = 0;
    let end = 0;
    try {
      start = Number(video.seekable.start(index));
      end = Number(video.seekable.end(index));
    } catch (error) {
      return null;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    const offset = Math.max(3, Math.min(300, Number(profile && profile.liveSyncSeconds) || 18));
    return Math.max(start, end - offset);
  }

  function liveEdgeTargetTime(video) {
    if (!video || !video.seekable || !video.seekable.length) return null;
    const index = video.seekable.length - 1;
    let start = 0;
    let end = 0;
    try {
      start = Number(video.seekable.start(index));
      end = Number(video.seekable.end(index));
    } catch (error) {
      return null;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    return Math.max(start, end - 0.75);
  }

  async function resyncCurrentChannel(reason) {
    const channel = loadedChannel();
    const video = els.video;
    if (!channel || !video || !state.loadedChannelKey) {
      state.liveSync.status = 'Load a channel before live resync.';
      renderProfileControls();
      return;
    }
    const profile = channelProfile(channel);
    const target = liveSyncTargetTime(video, profile);
    if (target === null) {
      state.liveSync.status = 'Live resync needs a stream with a seekable live window.';
      renderProfileControls();
      renderDiagnostics();
      log('Live resync unavailable for ' + channel.name + '.', 'warn');
      return;
    }
    const wasPaused = video.paused;
    try {
      video.currentTime = target;
      const nextProfile = updateChannelProfile(channel, {
        lastResyncAt: Date.now(),
        lastResyncReason: clean(reason) || 'manual'
      });
      state.liveSync.status = 'Resynced to live window for ' + channel.name + '.';
      setDiagnostic('playback', 'Live resync ' + Math.round(profile.liveSyncSeconds || 18) + 's');
      saveSettings();
      renderProfileControls();
      renderDiagnostics();
      log('Resynced ' + channel.name + ' to live window (' + (nextProfile.liveSyncSeconds || 18) + 's).');
      if (!wasPaused) {
        await video.play().catch(() => {});
      }
    } catch (error) {
      state.liveSync.status = 'Live resync failed: ' + String(error && error.message || 'seek blocked');
      setDiagnostic('lastError', state.liveSync.status);
      renderProfileControls();
      renderDiagnostics();
      log(state.liveSync.status, 'error');
    }
  }

  async function jumpToLiveEdge(reason) {
    const channel = loadedChannel();
    const video = els.video;
    if (!channel || !video || !state.loadedChannelKey) {
      state.liveSync.status = 'Load a live channel before jumping to live edge.';
      renderProfileControls();
      return;
    }
    const target = liveEdgeTargetTime(video);
    if (target === null) {
      state.liveSync.status = 'Live edge needs a stream with a seekable live window.';
      renderProfileControls();
      renderDiagnostics();
      log('Live edge unavailable for ' + channel.name + '.', 'warn');
      return;
    }
    const wasPaused = video.paused;
    try {
      video.currentTime = target;
      updateChannelProfile(channel, {
        lastResyncAt: Date.now(),
        lastResyncReason: clean(reason) || 'live-edge'
      });
      state.liveSync.status = 'Jumped to live edge for ' + channel.name + '.';
      setDiagnostic('playback', 'Live edge');
      saveSettings();
      renderProfileControls();
      renderDiagnostics();
      log('Jumped ' + channel.name + ' to live edge.');
      if (!wasPaused) {
        await video.play().catch(() => {});
      }
    } catch (error) {
      state.liveSync.status = 'Live edge failed: ' + String(error && error.message || 'seek blocked');
      setDiagnostic('lastError', state.liveSync.status);
      renderProfileControls();
      renderDiagnostics();
      log(state.liveSync.status, 'error');
    }
  }

  function copySelectedUrl() {
    const channel = selectedChannel();
    if (!channel || !channel.url) return;
    navigator.clipboard.writeText(channel.url).then(() => {
      log('Copied stream URL.');
    }).catch(() => {
      log(channel.url);
    });
  }

  function openSelectedUrl() {
    const channel = selectedChannel();
    if (!channel || !channel.url) return;
    window.open(channel.url, '_blank', 'noopener,noreferrer');
  }

  async function openSelectedInVideoSync() {
    const channel = selectedChannel();
    if (!channel || !channel.url) return;
    const profile = channelProfile(channel);
    const payload = {
      appId: 'vellum-video-sync',
      videoUrl: channel.url,
      title: channel.name,
      source: channel.sourceName || '',
      audioDelayMs: profile.audioSyncEnabled ? Number(profile.audioDelayMs) || 0 : 0,
      liveSyncSeconds: Number(profile.liveSyncSeconds) || 18
    };
    const sent = Bridge && typeof Bridge.intent === 'function'
      ? await Bridge.intent('vellum-video-sync:load-video', payload)
      : false;
    if (sent) {
      log('Sent ' + channel.name + ' to Video Sync.');
      Bridge.toast('Sent channel to Video Sync');
      return;
    }
    const text = 'Vellum Video Sync: ' + channel.name + '\n' + channel.url
      + (payload.audioDelayMs ? ('\nAudio delay: ' + payload.audioDelayMs + ' ms') : '')
      + '\nLive sync: ' + payload.liveSyncSeconds + ' s';
    try {
      await navigator.clipboard.writeText(text);
      log('Video Sync handoff copied to clipboard.');
    } catch (error) {
      log(text);
    }
  }

  function bindEvents() {
    if (els.sourcesMenuBtn) els.sourcesMenuBtn.addEventListener('click', () => togglePanelMenu('source'));
    if (els.detailsMenuBtn) els.detailsMenuBtn.addEventListener('click', () => togglePanelMenu('details'));
    if (els.focusModeBtn) els.focusModeBtn.addEventListener('click', toggleFocusMode);
    if (els.settingsBtn) els.settingsBtn.addEventListener('click', () => setSettingsDialogOpen(!settingsDialogIsOpen()));
    if (els.settingsCloseBtn) els.settingsCloseBtn.addEventListener('click', () => setSettingsDialogOpen(false));
    if (els.settingsDialog) {
      els.settingsDialog.addEventListener('click', (event) => {
        if (event.target === els.settingsDialog) setSettingsDialogOpen(false);
      });
    }
    if (els.appShell) {
      els.appShell.addEventListener('click', (event) => {
        if (state.openPanelMenu && event.target === els.appShell) closePanelMenus();
      });
    }
    [
      els.wideLayoutInput,
      els.idleWorkspaceInput,
      els.showSourcePanelInput,
      els.showDetailsPanelInput,
      els.showDiagnosticsInput
    ].filter(Boolean).forEach((element) => {
      element.addEventListener('change', applyLayoutSettingsFromUi);
    });
    if (els.resetLayoutBtn) els.resetLayoutBtn.addEventListener('click', resetLayoutSettings);
    els.sourceSelect.addEventListener('change', () => {
      state.sourceId = els.sourceSelect.value;
      state.settings.category = '';
      if (els.categorySelect) els.categorySelect.value = '';
      populateSourceFormForSelection();
      saveSettings();
      loadSource(false);
    });
    if (els.m3uSourceModeBtn) els.m3uSourceModeBtn.addEventListener('click', () => setSourceFormMode('m3u'));
    if (els.xcSourceModeBtn) els.xcSourceModeBtn.addEventListener('click', () => setSourceFormMode('xc'));
    if (els.testXcBtn) els.testXcBtn.addEventListener('click', () => {
      testXcFromForm().catch((error) => {
        setXcStatus(String(error && error.message || 'XC login test failed.'), 'error');
      });
    });
    if (els.addXcSourceBtn) els.addXcSourceBtn.addEventListener('click', () => {
      addOrUpdateXcSource().catch((error) => {
        setXcStatus(String(error && error.message || 'Could not add XC source.'), 'error');
      });
    });
    if (els.loadXcEpgBtn) els.loadXcEpgBtn.addEventListener('click', () => {
      loadSelectedXcEpg().catch((error) => {
        setXcStatus(String(error && error.message || 'XC guide could not be loaded.'), 'error');
      });
    });
    if (els.sourceManagerList) {
      els.sourceManagerList.addEventListener('change', () => {
        const checked = Array.from(els.sourceManagerList.querySelectorAll('input[type="checkbox"]:checked'))
          .map((input) => clean(input.dataset.sourceId))
          .filter(Boolean);
        state.enabledSourceIds = normalizedEnabledSourceIds(checked);
        saveSettings();
        renderSourceManager();
        renderSourceStatus();
        if (state.sourceId === MERGED_SOURCE_ID || state.sourceId === CURATED_SOURCE_ID) {
          loadSource(false);
        }
      });
    }
    els.reloadBtn.addEventListener('click', () => loadSource(true));
    els.importM3uBtn.addEventListener('click', () => {
      importM3uFromHostOrFile().catch((error) => {
        log('Import failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    if (els.importMetadataM3uBtn) {
      els.importMetadataM3uBtn.addEventListener('click', () => {
        importMetadataM3uFromHostOrFile().catch((error) => {
          log('Metadata import failed: ' + String(error && error.message || 'unknown error'), 'error');
        });
      });
    }
        els.fallbackM3uFileInput.addEventListener('change', async () => {
          const file = els.fallbackM3uFileInput.files && els.fallbackM3uFileInput.files[0];
          if (!file) return;
      try {
        const text = await readFallbackFile(file);
        showImportPreview(text, file.name);
      } catch (error) {
            log('Import failed: ' + String(error && error.message || 'unknown error'), 'error');
          }
        });
    if (els.fallbackMetadataM3uFileInput) {
      els.fallbackMetadataM3uFileInput.addEventListener('change', async () => {
        const file = els.fallbackMetadataM3uFileInput.files && els.fallbackMetadataM3uFileInput.files[0];
        if (!file) return;
        try {
          const text = await readFallbackFile(file);
          importMetadataM3uText(text, file.name);
        } catch (error) {
          log('Metadata import failed: ' + String(error && error.message || 'unknown error'), 'error');
        }
      });
    }
    if (els.confirmImportM3uBtn) els.confirmImportM3uBtn.addEventListener('click', () => {
      confirmPendingImport().catch((error) => {
        log('Import failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    if (els.cancelImportM3uBtn) els.cancelImportM3uBtn.addEventListener('click', cancelPendingImport);
        if (els.loadEpgBtn) els.loadEpgBtn.addEventListener('click', () => {
          loadEpgFromUrl().catch((error) => {
            log('EPG load failed: ' + String(error && error.message || 'unknown error'), 'error');
          });
        });
        if (els.importXmltvBtn) els.importXmltvBtn.addEventListener('click', () => {
          importXmltvFromHostOrFile().catch((error) => {
            log('XMLTV import failed: ' + String(error && error.message || 'unknown error'), 'error');
          });
        });
        if (els.epgSourceSelect) els.epgSourceSelect.addEventListener('change', () => {
          const source = selectedEpgSource();
          if (source) {
            state.activeEpgSourceId = source.id;
            if (els.epgSourceUrlInput) els.epgSourceUrlInput.value = source.url;
            if (els.epgSourceNameInput) els.epgSourceNameInput.value = source.name;
            state.settings.epgUrl = source.url;
            state.settings.epgName = source.name;
            saveSettings();
          }
          renderEpgStatus();
        });
        if (els.saveEpgSourceBtn) els.saveEpgSourceBtn.addEventListener('click', saveCurrentEpgSource);
        if (els.loadSavedEpgBtn) els.loadSavedEpgBtn.addEventListener('click', () => {
          loadSelectedEpgSource().catch((error) => {
            log('Saved EPG load failed: ' + String(error && error.message || 'unknown error'), 'error');
          });
        });
        if (els.removeEpgSourceBtn) els.removeEpgSourceBtn.addEventListener('click', removeSelectedEpgSource);
        if (els.exportEpgMatchesBtn) els.exportEpgMatchesBtn.addEventListener('click', exportEpgMatches);
        if (els.importEpgMatchesBtn) els.importEpgMatchesBtn.addEventListener('click', () => {
          importEpgMatchesFromHostOrFile().catch((error) => {
            log('EPG match import failed: ' + String(error && error.message || 'unknown error'), 'error');
          });
        });
        if (els.autoMatchVisibleEpgBtn) els.autoMatchVisibleEpgBtn.addEventListener('click', autoMatchVisibleEpgChannels);
        if (els.fallbackXmltvFileInput) els.fallbackXmltvFileInput.addEventListener('change', async () => {
          const file = els.fallbackXmltvFileInput.files && els.fallbackXmltvFileInput.files[0];
          if (!file) return;
          try {
            const text = await readFallbackFile(file);
            await importXmltvText(text, file.name);
          } catch (error) {
            log('XMLTV import failed: ' + String(error && error.message || 'unknown error'), 'error');
          }
        });
        if (els.fallbackEpgMatchFileInput) els.fallbackEpgMatchFileInput.addEventListener('change', async () => {
          const file = els.fallbackEpgMatchFileInput.files && els.fallbackEpgMatchFileInput.files[0];
          if (!file) return;
          try {
            const text = await readFallbackFile(file);
            await importEpgMatchesText(text, file.name);
          } catch (error) {
            log('EPG match import failed: ' + String(error && error.message || 'unknown error'), 'error');
          }
        });
        if (els.clearEpgBtn) els.clearEpgBtn.addEventListener('click', () => {
          clearEpgCache('No XMLTV guide loaded.');
          saveSettings();
          renderAll();
          log('Cleared EPG guide.');
        });
        if (els.clearRemindersBtn) els.clearRemindersBtn.addEventListener('click', () => {
          state.epgReminders = [];
          scheduleEpgReminders();
          saveSettings();
          renderReminderStatus();
          log('Cleared EPG reminders.');
        });
        if (els.channelsTabBtn) els.channelsTabBtn.addEventListener('click', () => {
          state.settings.epgView = 'channels';
          saveSettings();
          renderAll();
        });
        if (els.guideTabBtn) els.guideTabBtn.addEventListener('click', () => {
          state.settings.epgView = 'guide';
          saveSettings();
          renderAll();
        });
        if (els.guideScopeSelect) els.guideScopeSelect.addEventListener('change', () => {
          state.settings.epgScope = selectedGuideScope();
          saveSettings();
          renderGuidePanel();
          renderGuideProgramDetails();
        });
        if (els.epgReviewFilterSelect) els.epgReviewFilterSelect.addEventListener('change', () => {
          state.settings.epgReviewFilter = epgReviewFilter();
          saveSettings();
          renderEpgReview();
        });
        if (els.guideProgramWatchBtn) els.guideProgramWatchBtn.addEventListener('click', loadSelectedGuideProgramChannel);
        if (els.guideProgramReminderBtn) els.guideProgramReminderBtn.addEventListener('click', remindSelectedGuideProgram);
        els.clearSourceCacheBtn.addEventListener('click', () => {
          const source = selectedSource();
      if (!source || !state.cache[source.id]) return;
      delete state.cache[source.id];
      saveSettings();
      renderSourceStatus();
      log('Cleared cache for ' + source.name + '.');
    });
    els.addSourceBtn.addEventListener('click', () => {
      const added = SourceStore.addCustomSource(state.customSources, els.customSourceNameInput.value, els.customSourceUrlInput.value);
      if (!added) {
        log('Enter a valid M3U URL first.', 'warn');
        return;
      }
      state.customSources = added.customSources;
      state.sources = SourceStore.normalizeSources(state.customSources);
      state.enabledSourceIds = normalizedEnabledSourceIds(state.enabledSourceIds.concat(added.source.id));
      state.sourceId = added.source.id;
      els.customSourceNameInput.value = '';
      els.customSourceUrlInput.value = '';
      saveSettings();
      renderSources();
      loadSource(true);
    });
    els.removeSourceBtn.addEventListener('click', () => {
      const current = selectedSource();
      if (!current || current.readonly) return;
      state.customSources = SourceStore.removeCustomSource(state.customSources, current.id);
      state.sources = SourceStore.normalizeSources(state.customSources);
      delete state.sourceMappings[current.id];
      state.enabledSourceIds = normalizedEnabledSourceIds(state.enabledSourceIds.filter((id) => id !== current.id));
      state.sourceId = SourceStore.DEFAULT_SOURCE_ID;
      state.settings.category = '';
      if (els.categorySelect) els.categorySelect.value = '';
      if (els.customSourceNameInput) els.customSourceNameInput.value = '';
      if (els.xcServerUrlInput) els.xcServerUrlInput.value = '';
      if (els.xcUsernameInput) els.xcUsernameInput.value = '';
      if (els.xcPasswordInput) els.xcPasswordInput.value = '';
      setSourceFormMode('m3u');
      saveSettings();
      loadSource(false);
    });
    if (els.saveSourceMappingBtn) els.saveSourceMappingBtn.addEventListener('click', () => {
      const source = selectedSource();
      if (!source || isVirtualSource(source)) return;
      state.sourceMappings[source.id] = {
        countryMapText: els.countryMapInput ? String(els.countryMapInput.value || '') : '',
        categoryMapText: els.categoryMapInput ? String(els.categoryMapInput.value || '') : ''
      };
      saveSettings();
      log('Saved mapping for ' + source.name + '.');
      loadSource(false);
    });
    if (els.exportSourcesBtn) els.exportSourcesBtn.addEventListener('click', () => {
      exportSourceConfig().catch((error) => {
        log('Source export failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    if (els.importSourcesBtn) els.importSourcesBtn.addEventListener('click', () => {
      importSourceConfigFromHostOrFile().catch((error) => {
        log('Source config import failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    if (els.exportCuratedBtn) els.exportCuratedBtn.addEventListener('click', () => {
      exportCuratedM3u().catch((error) => {
        log('Curated export failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    if (els.exportFavoritesM3uBtn) els.exportFavoritesM3uBtn.addEventListener('click', exportFavoritesM3u);
    if (els.exportMyListM3uBtn) els.exportMyListM3uBtn.addEventListener('click', exportMyListM3u);
    if (els.fallbackSourceConfigFileInput) els.fallbackSourceConfigFileInput.addEventListener('change', async () => {
      const file = els.fallbackSourceConfigFileInput.files && els.fallbackSourceConfigFileInput.files[0];
      if (!file) return;
      try {
        const text = await readFallbackFile(file);
        await importSourceConfigText(text, file.name);
      } catch (error) {
        log('Source config import failed: ' + String(error && error.message || 'unknown error'), 'error');
      }
    });
        [
          els.searchInput,
          els.categorySelect,
          els.languageSelect,
          els.profileFilterSelect,
          els.favoritesOnlyInput,
          els.favoriteZapperInput,
          els.showHiddenInput,
          els.qualitySortInput,
          els.autoHideDeadInput,
          els.autoHideFailureCountInput
        ].filter(Boolean).forEach((element) => {
          element.addEventListener(element === els.searchInput ? 'input' : 'change', () => {
            renderChannelList();
            renderGuidePanel();
            renderChannelDetails();
            renderBatchTestControls();
            saveSettings();
          });
    });
    els.playPauseBtn.addEventListener('click', playPause);
    if (els.overlayPlayPauseBtn) els.overlayPlayPauseBtn.addEventListener('click', playPause);
    els.stopBtn.addEventListener('click', stopVideo);
    els.muteBtn.addEventListener('click', () => {
      els.video.muted = !els.video.muted;
      updatePlaybackUi();
      saveCurrentChannelVolume();
      saveSettings();
      renderProfileControls();
    });
    if (els.overlayMuteBtn) els.overlayMuteBtn.addEventListener('click', () => {
      els.video.muted = !els.video.muted;
      updatePlaybackUi();
      saveCurrentChannelVolume();
      saveSettings();
      renderProfileControls();
    });
    els.volumeInput.addEventListener('input', () => {
      els.video.volume = Math.max(0, Math.min(1, Number(els.volumeInput.value) / 100 || 0));
      if (els.video.volume > 0) els.video.muted = false;
      updatePlaybackUi();
      saveCurrentChannelVolume();
      saveSettings();
      renderProfileControls();
    });
    els.fullscreenBtn.addEventListener('click', toggleFullscreen);
    if (els.overlayFullscreenBtn) els.overlayFullscreenBtn.addEventListener('click', toggleFullscreen);
    if (els.pipBtn) els.pipBtn.addEventListener('click', () => {
      togglePictureInPicture().catch((error) => {
        log('Picture-in-picture failed: ' + String(error && error.message || 'unknown error'), 'warn');
      });
    });
    els.favoriteBtn.addEventListener('click', toggleFavorite);
    els.hideChannelBtn.addEventListener('click', () => {
      const channel = selectedChannel();
      if (!channel) return;
      const profile = channelProfile(channel);
      const nextHidden = !profile.hidden;
      updateChannelProfile(channel, { hidden: nextHidden });
      saveSettings();
      renderAll();
      log((nextHidden ? 'Hid ' : 'Unhid ') + channel.name + '.');
    });
    els.worksForMeBtn.addEventListener('click', () => {
      const channel = selectedChannel();
      if (!channel) return;
      markChannelWorks(channel);
      saveSettings();
      renderAll();
      log('Marked ' + channel.name + ' as working locally.');
    });
    els.copyUrlBtn.addEventListener('click', copySelectedUrl);
    els.openUrlBtn.addEventListener('click', openSelectedUrl);
    els.openVideoSyncBtn.addEventListener('click', () => {
      openSelectedInVideoSync().catch((error) => {
        log('Video Sync handoff failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    els.testChannelBtn.addEventListener('click', () => {
      testSelectedChannel().catch((error) => {
        log('Stream test failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    if (els.addChannelProfileBtn) els.addChannelProfileBtn.addEventListener('click', addChannelProfileTag);
    if (els.channelProfileInput) {
      els.channelProfileInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        addChannelProfileTag();
      });
    }
    if (els.startBatchTestBtn) {
      els.startBatchTestBtn.addEventListener('click', () => {
        runBatchStreamTest().catch((error) => {
          state.batchTest.active = false;
          state.batchTest.cancelRequested = false;
          renderBatchTestControls();
          log('Batch stream test failed: ' + String(error && error.message || 'unknown error'), 'error');
        });
      });
    }
    if (els.cancelBatchTestBtn) {
      els.cancelBatchTestBtn.addEventListener('click', cancelBatchStreamTest);
    }
    [els.batchTestScopeSelect, els.batchTestLimitInput].filter(Boolean).forEach((element) => {
      element.addEventListener('change', renderBatchTestControls);
      if (element === els.batchTestLimitInput) element.addEventListener('input', renderBatchTestControls);
    });
    if (els.alternativeSelect) {
      els.alternativeSelect.addEventListener('change', () => {
        const channel = selectedChannel();
        const alternative = selectedAlternativeEntry(channel);
        if (els.alternativeStatus && channel && alternative) {
          els.alternativeStatus.textContent = 'Selected: ' + alternativeLabel(channel, alternative);
        }
      });
    }
    if (els.pinAlternativeBtn) {
      els.pinAlternativeBtn.addEventListener('click', pinSelectedAlternative);
    }
    if (els.testAlternativeBtn) {
      els.testAlternativeBtn.addEventListener('click', () => {
        testSelectedAlternative().catch((error) => {
          log('Alternative stream test failed: ' + String(error && error.message || 'unknown error'), 'error');
        });
      });
    }
    if (els.testAllAlternativesBtn) {
      els.testAllAlternativesBtn.addEventListener('click', () => {
        testAllAlternatives().catch((error) => {
          log('Alternative batch test failed: ' + String(error && error.message || 'unknown error'), 'error');
        });
      });
    }
    if (els.epgChannelSelect) {
      els.epgChannelSelect.addEventListener('change', () => {
        const id = clean(els.epgChannelSelect.value);
        if (els.epgMatchStatus) {
          els.epgMatchStatus.textContent = id ? 'Selected: ' + epgChannelLabel(id) : 'Selected automatic EPG matching.';
        }
      });
    }
    if (els.bestEpgMatchBtn) els.bestEpgMatchBtn.addEventListener('click', selectBestEpgMatch);
    if (els.pinEpgMatchBtn) els.pinEpgMatchBtn.addEventListener('click', pinSelectedEpgMatch);
    if (els.verifyEpgMatchBtn) els.verifyEpgMatchBtn.addEventListener('click', markSelectedEpgMatchVerified);
    if (els.autoEpgMatchBtn) els.autoEpgMatchBtn.addEventListener('click', clearEpgMatch);
    els.audioTrackSelect.addEventListener('change', () => {
      const channel = selectedChannel();
      if (!channel) return;
      const profile = updateChannelProfile(channel, { audioTrack: els.audioTrackSelect.value || 'auto' });
      applySelectedAudioTrack(profile);
      saveSettings();
      renderProfileControls();
    });
    els.subtitleTrackSelect.addEventListener('change', () => {
      const channel = selectedChannel();
      if (!channel) return;
      const profile = updateChannelProfile(channel, { subtitleTrack: els.subtitleTrackSelect.value || 'off' });
      applySelectedSubtitleTrack(profile);
      saveSettings();
      renderProfileControls();
    });
    if (els.aspectModeSelect) els.aspectModeSelect.addEventListener('change', () => {
      const channel = selectedChannel();
      if (!channel) return;
      const profile = updateChannelProfile(channel, { aspectMode: normalizeAspectMode(els.aspectModeSelect.value) });
      applyVideoPresentation(profile);
      saveSettings();
      renderProfileControls();
    });
    if (els.zoomInput) els.zoomInput.addEventListener('input', () => {
      const channel = selectedChannel();
      if (!channel) return;
      const profile = updateChannelProfile(channel, { zoomPercent: Number(els.zoomInput.value) || 100 });
      applyVideoPresentation(profile);
      saveSettings();
      renderProfileControls();
    });
    if (els.autoMuteOnLoadInput) els.autoMuteOnLoadInput.addEventListener('change', () => {
      const channel = selectedChannel();
      if (!channel) return;
      updateChannelProfile(channel, { autoMuteOnLoad: !!els.autoMuteOnLoadInput.checked });
      saveSettings();
      renderProfileControls();
    });
    if (els.deinterlaceHintInput) els.deinterlaceHintInput.addEventListener('change', () => {
      const channel = selectedChannel();
      if (!channel) return;
      const profile = updateChannelProfile(channel, { deinterlaceHint: !!els.deinterlaceHintInput.checked });
      applyVideoPresentation(profile);
      saveSettings();
      renderProfileControls();
    });
    els.audioSyncEnabledInput.addEventListener('change', () => {
      const channel = selectedChannel();
      if (!channel) return;
      const profile = updateChannelProfile(channel, { audioSyncEnabled: !!els.audioSyncEnabledInput.checked });
      applyAudioSync(profile);
      saveSettings();
    });
    els.audioDelayInput.addEventListener('input', () => {
      const channel = selectedChannel();
      if (!channel) return;
      const profile = updateChannelProfile(channel, { audioDelayMs: Number(els.audioDelayInput.value) || 0 });
      applyAudioSync(profile);
      saveSettings();
    });
    function changeAudioDelay(delta) {
      const channel = selectedChannel();
      if (!channel) return;
      const current = Number(channelProfile(channel).audioDelayMs) || 0;
      const profile = updateChannelProfile(channel, { audioDelayMs: Math.max(-500, Math.min(500, current + delta)) });
      applyAudioSync(profile);
      saveSettings();
    }
    if (els.audioDelayMinusBtn) els.audioDelayMinusBtn.addEventListener('click', () => changeAudioDelay(-50));
    if (els.audioDelayPlusBtn) els.audioDelayPlusBtn.addEventListener('click', () => changeAudioDelay(50));
    if (els.audioDelayResetBtn) els.audioDelayResetBtn.addEventListener('click', () => {
      const channel = selectedChannel();
      if (!channel) return;
      const profile = updateChannelProfile(channel, { audioDelayMs: 0 });
      applyAudioSync(profile);
      saveSettings();
    });
    if (els.liveSyncInput) els.liveSyncInput.addEventListener('change', () => {
      const channel = selectedChannel();
      if (!channel) return;
      updateChannelProfile(channel, { liveSyncSeconds: Number(els.liveSyncInput.value) || 18 });
      saveSettings();
      renderProfileControls();
    });
    if (els.syncNowBtn) els.syncNowBtn.addEventListener('click', () => {
      resyncCurrentChannel('manual').catch((error) => {
        log('Live resync failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    if (els.liveEdgeBtn) els.liveEdgeBtn.addEventListener('click', () => {
      jumpToLiveEdge('live-edge').catch((error) => {
        log('Live edge failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    if (els.overlayLiveEdgeBtn) els.overlayLiveEdgeBtn.addEventListener('click', () => {
      jumpToLiveEdge('overlay-live-edge').catch((error) => {
        log('Live edge failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    function updateCompatibility(patch) {
      const channel = selectedChannel();
      updatePlaybackCompatibility(channel, patch);
      saveSettings();
      renderCompatibilityControls();
      renderDiagnostics();
    }
    if (els.compatOverrideInput) els.compatOverrideInput.addEventListener('change', () => {
      const channel = selectedChannel();
      if (!channel) return;
      setPlaybackOverride(channel, !!els.compatOverrideInput.checked);
      saveSettings();
      renderCompatibilityControls();
      renderDiagnostics();
    });
    if (els.compatPresetSelect) els.compatPresetSelect.addEventListener('change', () => {
      const preset = PLAYBACK_PRESETS[els.compatPresetSelect.value] ? els.compatPresetSelect.value : 'normal';
      updateCompatibility(Object.assign({ preset }, PLAYBACK_PRESETS[preset]));
    });
    if (els.playbackEngineSelect) els.playbackEngineSelect.addEventListener('change', () => {
      updateCompatibility({ playbackEngine: els.playbackEngineSelect.value || 'auto' });
    });
    [
      ['lowLatencyInput', 'lowLatencyMode'],
      ['enableWorkerInput', 'enableWorker'],
      ['capLevelToPlayerSizeInput', 'capLevelToPlayerSize'],
      ['conservativeRecoveryInput', 'conservativeRecovery']
    ].forEach(([id, key]) => {
      if (!els[id]) return;
      els[id].addEventListener('change', () => updateCompatibility({ [key]: !!els[id].checked }));
    });
    if (els.allowPiPInput) els.allowPiPInput.addEventListener('change', () => {
      state.settings.allowPictureInPicture = !!els.allowPiPInput.checked;
      saveSettings();
      renderPiPControls();
    });
    [
      ['maxBufferLengthInput', 'maxBufferLength'],
      ['maxMaxBufferLengthInput', 'maxMaxBufferLength'],
      ['backBufferLengthInput', 'backBufferLength'],
      ['hlsLiveSyncInput', 'liveSyncSeconds'],
      ['hlsLiveMaxLatencyInput', 'liveMaxLatencySeconds']
    ].forEach(([id, key]) => {
      if (!els[id]) return;
      els[id].addEventListener('change', () => updateCompatibility({ [key]: Number(els[id].value) }));
    });
    if (els.resetCompatibilityBtn) els.resetCompatibilityBtn.addEventListener('click', () => {
      const channel = selectedChannel();
      const profile = channel ? channelProfile(channel) : null;
      if (profile && profile.playbackOverride) {
        setPlaybackOverride(channel, false);
      } else {
        state.settings.playbackCompatibility = defaultPlaybackCompatibility();
      }
      saveSettings();
      renderCompatibilityControls();
      renderDiagnostics();
    });
    if (els.reloadWithCompatibilityBtn) els.reloadWithCompatibilityBtn.addEventListener('click', () => {
      const channel = loadedChannel();
      if (!channel) return;
      loadChannel(channel).catch((error) => {
        log('Reload with compatibility settings failed: ' + String(error && error.message || 'unknown error'), 'error');
      });
    });
    if (els.tryNativePlaybackBtn) els.tryNativePlaybackBtn.addEventListener('click', () => applyPlaybackSuggestion('native'));
    if (els.tryHlsJsPlaybackBtn) els.tryHlsJsPlaybackBtn.addEventListener('click', () => applyPlaybackSuggestion('hlsjs'));
    if (els.tryStablePlaybackBtn) els.tryStablePlaybackBtn.addEventListener('click', () => applyPlaybackSuggestion('stable'));
    if (els.tryLowLatencyPlaybackBtn) els.tryLowLatencyPlaybackBtn.addEventListener('click', () => applyPlaybackSuggestion('lowLatency'));
    if (els.tryLastWorkingPlaybackBtn) els.tryLastWorkingPlaybackBtn.addEventListener('click', () => applyPlaybackSuggestion('lastWorking'));
    els.resetProfileBtn.addEventListener('click', () => {
      const channel = selectedChannel();
      const key = profileKey(channel);
      if (!key) return;
      delete state.channelProfiles[key];
      state.audioSync.status = 'Channel profile reset.';
      saveSettings();
      applyChannelProfile(channel);
      renderChannelDetails();
      log('Reset profile for ' + channel.name + '.');
    });
    els.clearRecentBtn.addEventListener('click', () => {
      state.recent = [];
      saveSettings();
      renderRecent();
    });
    els.clearLogBtn.addEventListener('click', () => {
      els.logOutput.innerHTML = '';
    });
    els.video.addEventListener('play', updatePlaybackUi);
    els.video.addEventListener('pause', updatePlaybackUi);
    els.video.addEventListener('enterpictureinpicture', renderPiPControls);
    els.video.addEventListener('leavepictureinpicture', renderPiPControls);
    els.video.addEventListener('loadedmetadata', () => {
      const channel = selectedChannel();
      if (channel) {
        applyChannelProfile(channel);
        renderChannelDetails();
      }
    });
    els.video.addEventListener('durationchange', () => {
      updateLiveWindowDiagnostic();
      renderDiagnostics();
    });
    els.video.addEventListener('timeupdate', () => {
      updateLiveWindowDiagnostic();
    });
    els.video.addEventListener('error', () => {
      if (state.loading) return;
      const channel = selectedChannel();
      const message = 'Video error. This stream may be offline, geo-blocked, blocked by CORS, or use an unsupported codec.';
      setOverlay('Playback error', message, 'error');
      const code = els.video && els.video.error ? ('Media error ' + els.video.error.code) : message;
      setDiagnostic('lastError', code);
      if (channel) recordChannelLoadFailure(channel, code);
      renderDiagnostics();
      log((channel ? channel.name + ': ' : '') + message, 'error');
      updatePlaybackUi();
    });
    document.addEventListener('fullscreenchange', updatePlaybackUi);
    document.addEventListener('keydown', handleKeyboardShortcuts);
  }

  function applySettingsToUi() {
    if (els.searchInput) els.searchInput.value = state.settings.search || '';
    if (els.profileFilterSelect) els.profileFilterSelect.value = clean(state.settings.profileFilter);
    if (els.epgSourceUrlInput) els.epgSourceUrlInput.value = state.settings.epgUrl || state.epg.sourceUrl || '';
    if (els.epgSourceNameInput) els.epgSourceNameInput.value = state.settings.epgName || state.epg.sourceName || '';
    if (els.guideScopeSelect) els.guideScopeSelect.value = state.settings.epgScope || 'all';
    if (els.epgReviewFilterSelect) els.epgReviewFilterSelect.value = state.settings.epgReviewFilter || 'problems';
    if (els.favoritesOnlyInput) els.favoritesOnlyInput.checked = !!state.settings.favoritesOnly;
    if (els.favoriteZapperInput) els.favoriteZapperInput.checked = !!state.settings.favoriteZapper;
    if (els.showHiddenInput) els.showHiddenInput.checked = !!state.settings.showHidden;
    if (els.qualitySortInput) els.qualitySortInput.checked = state.settings.qualitySort !== false;
    if (els.autoHideDeadInput) els.autoHideDeadInput.checked = state.settings.autoHideDead !== false;
    if (els.autoHideFailureCountInput) els.autoHideFailureCountInput.value = String(state.settings.autoHideFailureCount || 3);
    if (els.allowPiPInput) els.allowPiPInput.checked = !!state.settings.allowPictureInPicture;
    syncLayoutSettingsInputs();
    if (els.video) {
      els.video.volume = Math.max(0, Math.min(1, Number(state.settings.volume) || 0.8));
      els.video.muted = !!state.settings.muted;
    }
    applyFocusMode();
    scheduleEpgReminders();
    updatePlaybackUi();
  }

  async function boot() {
    collectElements();
    bindEvents();
    Bridge.setTitle('Vellum IPTV');
    await loadSettings();
    renderSources();
    populateSourceFormForSelection();
    applySettingsToUi();
    updateTopStatus('Ready - build ' + BUILD);
    await loadSource(false);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
