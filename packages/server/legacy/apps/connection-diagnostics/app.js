(function (root) {
  'use strict';

  var Host = root.ConnectionDiagnosticHost;
  var Core = root.VellumConnectionDiagnosticsCore;
  var Shadow = root.VellumDiagnosticShadowTransport;
  var APP_VERSION = '0.7.0';
  var PENDING_REPORTS_KEY = 'vellum.connectionDiagnostics.pendingReports.v1';
  var REPORT_BROTLI_CAPABILITY = 'diagnostic-report-br-v1';
  var REPORT_WIRE_LIMIT_BYTES = 60 * 1024;
  var REPORT_RAW_FALLBACK_BYTES = 48 * 1024;
  var REPORT_BUILD_LIMIT_CHARS = 600000;
  var MAX_EVENTS = 1200;
  var MAX_SAMPLES = 160;
  var MAX_ROLL_TESTS = 1000;
  var QUICK_PHASE_DURATION_MS = 15000;
  var QUICK_BASELINE_BURST_COUNT = 4;
  var QUICK_PHASE_BURST_COUNT = 4;
  var QUICK_COMBINED_BURST_COUNT = 8;
  var ROGER_LOAD_DURATION_MS = 40000;
  var ROGER_LOAD_WITNESS_TAIL_MS = 10000;
  var ROGER_COMPLETION_ALARM_DURATION_MS = 60000;
  var ROGER_COMPLETION_ALARM_PULSE_INTERVAL_MS = 1200;
  var ROGER_COMPLETION_ALARM_PULSE_DURATION_MS = 700;
  var INCIDENT_CAPTURE_MODE = 'incident-capture';
  var INCIDENT_CAPTURE_SYSTEM = 'd6';
  var INCIDENT_CAPTURE_SNAPSHOT_INTERVAL_MS = 10000;
  var ROGER_RECEIVE_BURST_SIZE = 2;
  var ROGER_RECEIVE_BURST_SPACING_MS = 180;
  var ROGER_RECEIVE_LOAD_SCHEDULE = [
    { offsetMs: 8000, kind: 'single', label: 'roger-load-08s-single' },
    { offsetMs: 12000, kind: 'burst', label: 'roger-load-12s-burst' },
    { offsetMs: 16000, kind: 'single', label: 'roger-load-16s-single' },
    { offsetMs: 20000, kind: 'burst', label: 'roger-load-20s-burst' },
    { offsetMs: 24000, kind: 'single', label: 'roger-load-24s-single' },
    { offsetMs: 26000, kind: 'burst', label: 'roger-load-26s-burst' },
    { offsetMs: 28000, kind: 'burst', label: 'roger-load-28s-burst' },
    { offsetMs: 30000, kind: 'burst', label: 'roger-load-30s-burst' },
    { offsetMs: 32000, kind: 'burst', label: 'roger-load-32s-burst' },
    { offsetMs: 34000, kind: 'burst', label: 'roger-load-34s-burst' },
    { offsetMs: 36000, kind: 'burst', label: 'roger-load-36s-burst' },
    { offsetMs: 38000, kind: 'burst', label: 'roger-load-38s-burst' }
  ];
  var SOAK_APP_ROLL_MIN_INTERVAL_MS = 8000;
  var SOAK_APP_ROLL_MAX_INTERVAL_MS = 17000;
  var SOAK_APP_BURST_EVERY_GROUPS = 8;
  var SOAK_APP_BURST_SIZE = 10;
  var SOAK_APP_BURST_SPACING_MS = 75;
  var SOAK_PRODUCTION_PROBE_INTERVAL_MS = 5 * 60 * 1000;
  var SOAK_PRODUCTION_PROBE_POLL_MS = 1000;
  var REQUIRED_DIAGNOSTIC_SCHEMA_VERSION = 7;
  var REQUIRED_SERVER_CAPABILITIES = [
    'roll-result-v1',
    'roll-result-recovery-v1',
    'diagnostic-echo-v1',
    'diagnostic-asymmetric-load-v1',
    'diagnostic-directional-probe-v1',
    'diagnostic-multiuser-load-v1',
    'diagnostic-roll-witness-v1',
    'diagnostic-report-br-v1',
    'diagnostic-watchdog-v1',
    'diagnostic-report-persistence-v1'
  ];
  var INCIDENT_REQUIRED_SERVER_CAPABILITIES = [
    'roll-result-v1',
    'roll-result-recovery-v1',
    'diagnostic-report-persistence-v1'
  ];
  var LOAD_PROFILES = [
    { id: 'network', label: 'nettverk', backgroundTrafficEnabled: true, mapLoadEnabled: false, shadowRolls: 0 },
    { id: 'tsim', label: 'TSim', backgroundTrafficEnabled: false, mapLoadEnabled: true, shadowRolls: 12 },
    { id: 'combined', label: 'kombinert', backgroundTrafficEnabled: true, mapLoadEnabled: true, shadowRolls: 12 }
  ];
  var ROLL_PROFILES = [
    {
      id: 'skokk',
      label: 'Skokk',
      expectedDice: 2,
      sides: 12,
      expression: function (marker) { return '2d12"' + marker + '"'; }
    },
    {
      id: 'm0',
      label: 'M0',
      expectedDice: 4,
      sides: 6,
      expression: function (marker) {
        return '2d6"2e ' + marker + '"+1d6"1f ' + marker + '"+1d6"1p ' + marker + '"';
      }
    },
    {
      id: 'd6',
      label: 'D6',
      expectedDice: 3,
      sides: 6,
      expression: function (marker) { return '"' + marker + '"3t6+1'; }
    }
  ];
  var state = {
    running: false,
    stopping: false,
    soak: false,
    mode: 'quick',
    runId: '',
    startedAt: 0,
    finishedAt: 0,
    hostInfo: null,
    firstSnapshot: null,
    latestSnapshot: null,
    samples: [],
    events: [],
    rollTests: [],
    receivePathTests: [],
    receivePathSummary: null,
    reportId: '',
    reportStatus: 'idle',
    reportMessage: '',
    sendingReport: false,
    completionStatus: 'idle',
    completionMessage: 'Klar til å fange D6-feilen uten å lage ekstra belastning.',
    completionPingCount: 0,
    completionAlarmActive: false,
    completionAlarmEndsAt: 0,
    incidentCapture: null,
    userInfo: null,
    gmReports: [],
    exportingReportId: '',
    exportingRepro: false,
    reproPlayer: null,
    reproFilename: '',
    timers: new Set(),
    userInfoRetryTimer: null,
    reportRetryTimer: null,
    reportRetryAttempts: 0,
    retryingPendingReports: false,
    lastReport: null,
    rollProfileIndex: 0,
    rollMarkerSequence: 0,
    rollJitterState: 1,
    activeLoadProfile: 'baseline',
    subscriptionAck: false,
    serverCapabilities: [],
    serverDiagnosticSchemaVersion: 0,
    preflight: null,
    shadowTest: null,
    loadWindows: [],
    failedLoadWindows: [],
    loadTotals: { windows: 0, failedWindows: 0, unsupportedWindows: 0, delayedResponses: 0, trafficFailures: 0, directionalStalls: 0, hardDirectionalStalls: 0, fileQueueWarnings: 0, byProfile: {} },
    serverLifecycleEvents: [],
    serverLifecycleEventKeys: {},
    connectionLifecycleEvents: [],
    connectionLifecycleEventKeys: {},
    productionTimelineEvents: [],
    productionTimelineEventKeys: {},
    lastServerRuntimeStartedAt: 0,
    diagnosticStatusFailureSince: 0,
    diagnosticStatusFailureCount: 0,
    clientMatrix: null,
    clientMatrixError: '',
    clientMatrixLoading: false,
    clientMatrixTimer: null,
    clientMatrixRefreshMs: 5000,
    clientMatrixSortKey: 'lost',
    clientMatrixSortDirection: -1,
    clientMatrixTraffic: {}
  };

  var els = {};
  var completionAudioContext = null;
  var completionAudioPrimed = false;
  var completionAlarmGain = null;
  var completionAlarmTimer = null;

  function byId(id) { return document.getElementById(id); }

  function init() {
    ['runState', 'startIncidentBtn', 'startReceiveBtn', 'stopBtn', 'stopAlarmBtn', 'durationSelect', 'intervalSelect', 'includeRolls', 'completionSummary',
      'submitBtn', 'downloadBtn', 'gmReportsBtn', 'exportReproBtn', 'openReproBtn', 'reproFileInput',
      'reportId', 'sampleCount', 'metrics', 'eventRows', 'clearBtn',
      'clientMatrixBand', 'clientMatrixStatus', 'clientMatrixInterval', 'refreshClientMatrixBtn', 'clientMatrixRows',
      'gmReportsDialog', 'refreshReportsBtn', 'closeReportsBtn', 'gmReportCount', 'gmReportError', 'gmReportExportStatus', 'gmReportRows',
      'gmReportDetail', 'reproDialog', 'reproStatus', 'closeReproBtn', 'reproPreviousBtn', 'reproPlayBtn',
      'reproNextBtn', 'reproSpeed', 'reproTimeline', 'reproPosition', 'reproEvent', 'reproState'].forEach(function (id) {
      els[id] = byId(id);
    });
    els.startIncidentBtn.addEventListener('click', function () {
      primeCompletionAudio();
      startIncidentCaptureTest().catch(function (error) {
        addEvent('Test', 'error', cleanMessage(error && error.message || error), 0);
        state.completionStatus = 'error';
        state.completionMessage = 'D6-fangsten ble avbrutt av en uventet feil.';
        render();
      });
    });
    els.startReceiveBtn.addEventListener('click', function () {
      primeCompletionAudio();
      startRogerReceiveTest().catch(function (error) {
        addEvent('Test', 'error', cleanMessage(error && error.message || error), 0);
        state.completionStatus = 'error';
        state.completionMessage = 'Testen ble avbrutt av en uventet feil.';
        render();
      });
    });
    els.stopBtn.addEventListener('click', stopTest);
    els.stopAlarmBtn.addEventListener('click', function () { stopCompletionAlarm(true); });
    els.submitBtn.addEventListener('click', function () { submitCurrentReport(false); });
    els.downloadBtn.addEventListener('click', downloadReport);
    els.gmReportsBtn.addEventListener('click', openGmReports);
    els.exportReproBtn.addEventListener('click', exportReproducibleEvents);
    els.openReproBtn.addEventListener('click', function () {
      els.reproFileInput.value = '';
      els.reproFileInput.click();
    });
    els.reproFileInput.addEventListener('change', loadReproducibleEventFile);
    els.closeReproBtn.addEventListener('click', closeReproducibleEventPlayer);
    els.reproPreviousBtn.addEventListener('click', function () {
      if (state.reproPlayer) state.reproPlayer.step(-1);
    });
    els.reproPlayBtn.addEventListener('click', function () {
      if (!state.reproPlayer) return;
      if (state.reproPlayer.playing) state.reproPlayer.pause();
      else state.reproPlayer.play();
    });
    els.reproNextBtn.addEventListener('click', function () {
      if (state.reproPlayer) state.reproPlayer.step(1);
    });
    els.reproSpeed.addEventListener('change', function () {
      if (state.reproPlayer) state.reproPlayer.setSpeed(els.reproSpeed.value);
    });
    els.reproTimeline.addEventListener('input', function () {
      if (state.reproPlayer) state.reproPlayer.seek(Number(els.reproTimeline.value) - 1);
    });
    els.refreshReportsBtn.addEventListener('click', refreshGmReports);
    els.closeReportsBtn.addEventListener('click', closeGmReports);
    els.refreshClientMatrixBtn.addEventListener('click', function () {
      refreshClientMatrix(true);
    });
    els.clientMatrixInterval.addEventListener('change', function () {
      state.clientMatrixRefreshMs = Math.max(0, Number(els.clientMatrixInterval.value) || 0);
      stopClientMatrixTimer();
      if (state.clientMatrixRefreshMs > 0) refreshClientMatrix(true);
      else renderClientMatrix();
    });
    els.clientMatrixBand.addEventListener('click', function (event) {
      var button = event.target && event.target.closest
        ? event.target.closest('[data-matrix-sort]')
        : null;
      if (!button) return;
      var sortKey = String(button.getAttribute('data-matrix-sort') || '');
      if (!sortKey) return;
      if (state.clientMatrixSortKey === sortKey) {
        state.clientMatrixSortDirection *= -1;
      } else {
        state.clientMatrixSortKey = sortKey;
        state.clientMatrixSortDirection = sortKey === 'username' ? 1 : -1;
      }
      renderClientMatrix();
    });
    els.gmReportRows.addEventListener('click', function (event) {
      var button = event.target && event.target.closest ? event.target.closest('[data-report-id]') : null;
      if (!button) return;
      var reportId = button.getAttribute('data-report-id');
      if (button.getAttribute('data-report-action') === 'export') exportGmReport(reportId);
      else openGmReport(reportId);
    });
    els.clearBtn.addEventListener('click', function () { state.events = []; renderEvents(); });
    root.addEventListener('online', retryPendingReports);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && isGmUser() && state.clientMatrixRefreshMs > 0) {
        refreshClientMatrix(false);
      }
    });
    root.addEventListener('beforeunload', function () {
      stopTest();
      stopClientMatrixTimer();
      disposeReproducibleEventPlayer();
      closeCompletionAudio();
    });
    if (root.VellumAppLifecycle) {
      root.VellumAppLifecycle.subscribe(function (event) {
        if (event && event.state === 'disposed') {
          stopTest();
          stopUserInfoRetryTimer();
          stopReportRetryTimer();
          stopClientMatrixTimer();
          disposeReproducibleEventPlayer();
          closeCompletionAudio();
        }
      });
    }
    render();
    loadUserInfo(15);
    retryPendingReports();
  }

  function stopUserInfoRetryTimer() {
    if (state.userInfoRetryTimer) root.clearTimeout(state.userInfoRetryTimer);
    state.userInfoRetryTimer = null;
  }

  async function loadUserInfo(retriesRemaining) {
    stopUserInfoRetryTimer();
    try {
      state.userInfo = await Host.getUserInfo();
      els.gmReportsBtn.hidden = !(state.userInfo && (state.userInfo.isGM || state.userInfo.isSL));
      els.exportReproBtn.hidden = !canExportServerLog();
      els.openReproBtn.hidden = !isGmUser();
    } catch (_) {
      state.userInfo = null;
      els.gmReportsBtn.hidden = true;
      els.exportReproBtn.hidden = true;
      els.openReproBtn.hidden = true;
    }
    updateClientMatrixAvailability();
    if (!isGmUser() && Number(retriesRemaining) > 0) {
      state.userInfoRetryTimer = root.setTimeout(function () {
        loadUserInfo(Number(retriesRemaining) - 1);
      }, 1000);
    }
  }

  function makeRunId() {
    return 'browser-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function seedRollJitter(runId) {
    var hash = 2166136261;
    String(runId || '').split('').forEach(function (character) {
      hash ^= character.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    });
    return hash >>> 0 || 1;
  }

  function nextSoakRollInterval() {
    state.rollJitterState = (Math.imul(state.rollJitterState, 1664525) + 1013904223) >>> 0;
    var span = SOAK_APP_ROLL_MAX_INTERVAL_MS - SOAK_APP_ROLL_MIN_INTERVAL_MS + 1;
    return SOAK_APP_ROLL_MIN_INTERVAL_MS + (state.rollJitterState % span);
  }

  function nowText(timestamp) {
    try { return new Date(timestamp || Date.now()).toLocaleTimeString('nb-NO'); }
    catch (_) { return ''; }
  }

  function cleanMessage(value) {
    return String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, 240);
  }

  function startSilentCompletionAudioSource(context) {
    if (!context || completionAudioPrimed) return;
    try {
      if (typeof context.createBuffer === 'function' && typeof context.createBufferSource === 'function') {
        var buffer = context.createBuffer(1, 1, 22050);
        var source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.start(0);
      } else if (typeof context.createOscillator === 'function' && typeof context.createGain === 'function') {
        var oscillator = context.createOscillator();
        var gain = context.createGain();
        gain.gain.setValueAtTime(0, Number(context.currentTime || 0));
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start();
        oscillator.stop(Number(context.currentTime || 0) + 0.02);
      } else {
        return;
      }
      completionAudioPrimed = true;
    } catch (_) {}
  }

  function primeCompletionAudio() {
    var AudioContextType = root.AudioContext || root.webkitAudioContext;
    if (!AudioContextType) return null;
    try {
      if (!completionAudioContext || completionAudioContext.state === 'closed') {
        completionAudioContext = new AudioContextType();
        completionAudioPrimed = false;
      }
      startSilentCompletionAudioSource(completionAudioContext);
      if (completionAudioContext.state === 'suspended' && typeof completionAudioContext.resume === 'function') {
        var resumed = completionAudioContext.resume();
        if (resumed && typeof resumed.catch === 'function') resumed.catch(function () {});
      }
      return completionAudioContext;
    } catch (_) {
      return null;
    }
  }

  function closeCompletionAudio() {
    stopCompletionAlarm(false);
    if (!completionAudioContext || typeof completionAudioContext.close !== 'function') {
      completionAudioContext = null;
      completionAudioPrimed = false;
      return;
    }
    try {
      var closed = completionAudioContext.close();
      if (closed && typeof closed.catch === 'function') closed.catch(function () {});
    } catch (_) {}
    completionAudioContext = null;
    completionAudioPrimed = false;
  }

  function stopCompletionAlarm(updateUi) {
    if (completionAlarmTimer) root.clearTimeout(completionAlarmTimer);
    completionAlarmTimer = null;
    if (completionAlarmGain) {
      try {
        var now = completionAudioContext ? Number(completionAudioContext.currentTime || 0) : 0;
        if (completionAlarmGain.gain && typeof completionAlarmGain.gain.cancelScheduledValues === 'function') {
          completionAlarmGain.gain.cancelScheduledValues(now);
        }
        if (completionAlarmGain.gain && typeof completionAlarmGain.gain.setValueAtTime === 'function') {
          completionAlarmGain.gain.setValueAtTime(0, now);
        }
        if (typeof completionAlarmGain.disconnect === 'function') completionAlarmGain.disconnect();
      } catch (_) {}
    }
    completionAlarmGain = null;
    state.completionAlarmActive = false;
    state.completionAlarmEndsAt = 0;
    if (updateUi && root.speechSynthesis && typeof root.speechSynthesis.cancel === 'function') {
      try { root.speechSynthesis.cancel(); } catch (_) {}
    }
    if (updateUi && els.stopAlarmBtn) render();
  }

  function scheduleCompletionNote(context, frequency, startsAt, duration, peakGain, oscillatorType, output) {
    var oscillator = context.createOscillator();
    var gain = context.createGain();
    oscillator.type = oscillatorType || 'sine';
    oscillator.frequency.setValueAtTime(frequency, startsAt);
    gain.gain.setValueAtTime(0.0001, startsAt);
    gain.gain.exponentialRampToValueAtTime(peakGain, startsAt + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, startsAt + duration);
    oscillator.connect(gain);
    gain.connect(output || context.destination);
    oscillator.start(startsAt);
    oscillator.stop(startsAt + duration + 0.02);
  }

  function scheduleCompletionPing(context, status) {
    var now = Number(context.currentTime || 0) + 0.02;
    var firstFrequency = status === 'ok' ? 740 : status === 'warn' ? 587 : 440;
    var secondFrequency = status === 'ok' ? 988 : status === 'warn' ? 494 : 349;
    scheduleCompletionNote(context, firstFrequency, now, 0.24, 0.18);
    scheduleCompletionNote(context, secondFrequency, now + 0.2, 0.32, 0.2);
  }

  function scheduleRogerCompletionAlarm(context, status) {
    stopCompletionAlarm(false);
    var now = Number(context.currentTime || 0) + 0.02;
    var pulseIntervalSeconds = ROGER_COMPLETION_ALARM_PULSE_INTERVAL_MS / 1000;
    var pulseDurationSeconds = ROGER_COMPLETION_ALARM_PULSE_DURATION_MS / 1000;
    var pulseCount = Math.ceil(ROGER_COMPLETION_ALARM_DURATION_MS / ROGER_COMPLETION_ALARM_PULSE_INTERVAL_MS);
    var primaryFrequencies = status === 'ok' ? [330, 392] : [220, 196];
    var secondaryFrequencies = status === 'ok' ? [440, 523] : [294, 262];
    completionAlarmGain = context.createGain();
    completionAlarmGain.gain.setValueAtTime(1, now);
    completionAlarmGain.connect(context.destination);
    for (var index = 0; index < pulseCount; index += 1) {
      var startsAt = now + (index * pulseIntervalSeconds);
      var frequencyIndex = index % primaryFrequencies.length;
      scheduleCompletionNote(
        context,
        primaryFrequencies[frequencyIndex],
        startsAt,
        pulseDurationSeconds,
        0.72,
        'square',
        completionAlarmGain
      );
      scheduleCompletionNote(
        context,
        secondaryFrequencies[frequencyIndex],
        startsAt,
        pulseDurationSeconds,
        0.28,
        'sawtooth',
        completionAlarmGain
      );
    }
    state.completionAlarmActive = true;
    state.completionAlarmEndsAt = Date.now() + ROGER_COMPLETION_ALARM_DURATION_MS;
    completionAlarmTimer = root.setTimeout(function () {
      stopCompletionAlarm(true);
    }, ROGER_COMPLETION_ALARM_DURATION_MS);
  }

  function speakRogerCompletion(status) {
    if (!root.speechSynthesis || typeof root.SpeechSynthesisUtterance !== 'function') return;
    try {
      root.speechSynthesis.cancel();
      var text = status === 'ok'
        ? 'Roger! Testen er ferdig. Ja, den er virkelig ferdig.'
        : 'Roger! Testen er ferdig, og den fant noe mistenkelig.';
      var utterance = new root.SpeechSynthesisUtterance(text);
      utterance.lang = 'nb-NO';
      utterance.rate = 0.92;
      utterance.pitch = 1.08;
      utterance.volume = 1;
      root.speechSynthesis.speak(utterance);
    } catch (_) {}
  }

  function playCompletionPing(status) {
    state.completionPingCount += 1;
    var context = completionAudioContext || primeCompletionAudio();
    if (context && typeof context.createOscillator === 'function' && typeof context.createGain === 'function') {
      var schedule = function () {
        try {
          if (state.mode === 'roger-receive' || state.mode === INCIDENT_CAPTURE_MODE) {
            scheduleRogerCompletionAlarm(context, status);
          }
          else scheduleCompletionPing(context, status);
        } catch (_) {
          // The visible and live-region completion status remains available.
        }
      };
      if (context.state === 'suspended' && typeof context.resume === 'function') {
        try {
          var resumed = context.resume();
          if (resumed && typeof resumed.then === 'function') {
            resumed.then(schedule).catch(function () {});
          } else {
            schedule();
          }
        } catch (_) {}
      } else {
        schedule();
      }
    }
    if (state.mode === 'roger-receive' || state.mode === INCIDENT_CAPTURE_MODE) {
      speakRogerCompletion(status);
    }
    try {
      root.dispatchEvent(new CustomEvent('vellum-diagnostic-complete', {
        detail: {
          status: status,
          message: state.completionMessage,
          runId: state.runId
        }
      }));
    } catch (_) {}
  }

  function addEvent(stage, level, detail, durationMs, data) {
    state.events.push({
      at: Date.now(),
      stage: cleanMessage(stage),
      level: level || 'ok',
      detail: cleanMessage(detail),
      durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
      data: data || null
    });
    if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS);
    renderEvents();
  }

  async function timed(stage, work) {
    var startedAt = Date.now();
    try {
      var result = await work();
      addEvent(stage, 'ok', 'OK', Date.now() - startedAt);
      return result;
    } catch (error) {
      addEvent(stage, 'error', error && error.message || String(error), Date.now() - startedAt);
      throw error;
    }
  }

  function resetRun(soak, mode) {
    stopCompletionAlarm(false);
    stopTimer();
    state.running = true;
    state.stopping = false;
    state.soak = !!soak;
    state.mode = String(mode || (state.soak ? 'soak' : 'quick'));
    state.runId = makeRunId();
    state.rollJitterState = seedRollJitter(state.runId);
    state.startedAt = Date.now();
    state.finishedAt = 0;
    state.hostInfo = null;
    state.firstSnapshot = null;
    state.latestSnapshot = null;
    state.samples = [];
    state.events = [];
    state.rollTests = [];
    state.receivePathTests = [];
    state.receivePathSummary = null;
    state.reportId = '';
    state.reportStatus = 'idle';
    state.reportMessage = '';
    state.sendingReport = false;
    state.completionStatus = 'running';
    state.completionMessage = state.mode === INCIDENT_CAPTURE_MODE
      ? 'Fanger D6-feilen. Ett produksjonskast kan vente på full timeout.'
      : 'Testen kjører. Dette kan ta litt over ett minutt.';
    state.completionPingCount = 0;
    state.completionAlarmActive = false;
    state.completionAlarmEndsAt = 0;
    state.incidentCapture = null;
    state.lastReport = null;
    state.rollProfileIndex = 0;
    state.rollMarkerSequence = 0;
    state.activeLoadProfile = 'baseline';
    state.subscriptionAck = false;
    state.serverCapabilities = [];
    state.serverDiagnosticSchemaVersion = 0;
    state.preflight = null;
    state.shadowTest = null;
    state.loadWindows = [];
    state.failedLoadWindows = [];
    state.loadTotals = { windows: 0, failedWindows: 0, unsupportedWindows: 0, delayedResponses: 0, trafficFailures: 0, directionalStalls: 0, hardDirectionalStalls: 0, fileQueueWarnings: 0, byProfile: {} };
    state.serverLifecycleEvents = [];
    state.serverLifecycleEventKeys = {};
    state.connectionLifecycleEvents = [];
    state.connectionLifecycleEventKeys = {};
    state.productionTimelineEvents = [];
    state.productionTimelineEventKeys = {};
    state.lastServerRuntimeStartedAt = 0;
    state.diagnosticStatusFailureSince = 0;
    state.diagnosticStatusFailureCount = 0;
    if (Host && typeof Host.clearMessageTrace === 'function') Host.clearMessageTrace();
    var willTestDice = state.mode === 'roger-receive' || state.mode === INCIDENT_CAPTURE_MODE || els.includeRolls.checked;
    setStatus('bridge', 'pending', 'Tester');
    setStatus('websocket', 'pending', 'Tester');
    setStatus('subscription', 'pending', 'Tester');
    setStatus('server', 'pending', 'Tester');
    setStatus('dice', willTestDice ? 'pending' : 'unknown', willTestDice ? 'Tester' : 'Hoppes over');
    render();
  }

  async function startQuickTest() {
    if (state.running) return;
    resetRun(false, 'quick');
    await loadUserInfo(0);
    try {
      await runQuickDiagnostic();
    } finally {
      await finishRun();
    }
  }

  async function startRogerReceiveTest() {
    if (state.running) return;
    resetRun(false, 'roger-receive');
    await loadUserInfo(0);
    try {
      await runRogerReceiveDiagnostic();
    } catch (error) {
      addEvent('Test', 'error', cleanMessage(error && error.message || error), 0);
      setStatus('server', 'error', 'Testen ble avbrutt');
      setStatus('dice', 'error', 'Testen ble avbrutt');
    } finally {
      await finishRun();
    }
  }

  async function startIncidentCaptureTest() {
    if (state.running) return;
    resetRun(false, INCIDENT_CAPTURE_MODE);
    await loadUserInfo(0);
    try {
      await runIncidentCaptureDiagnostic();
    } catch (error) {
      addEvent('D6 !-fangst', 'error', cleanMessage(error && error.message || error), 0);
      setStatus('server', 'error', 'Fangsten ble avbrutt');
      setStatus('dice', 'error', 'Fangsten ble avbrutt');
    } finally {
      await finishRun();
    }
  }

  function mergeServerCapabilities(capabilities) {
    if (!Array.isArray(capabilities)) return;
    capabilities.forEach(function (capability) {
      var value = String(capability || '').trim();
      if (value && state.serverCapabilities.indexOf(value) < 0) state.serverCapabilities.push(value);
    });
    state.serverCapabilities.sort();
  }

  function captureServerCapabilities(snapshot) {
    snapshot = snapshot && typeof snapshot === 'object' ? snapshot : {};
    state.serverDiagnosticSchemaVersion = Math.max(
      state.serverDiagnosticSchemaVersion,
      Number(snapshot.diagnosticSchemaVersion || 0),
      Number(snapshot.serverStatus && snapshot.serverStatus.diagnosticSchemaVersion || 0)
    );
    mergeServerCapabilities(snapshot.serverCapabilities);
    mergeServerCapabilities(snapshot.capabilities);
    mergeServerCapabilities(snapshot.serverStatus && snapshot.serverStatus.capabilities);
    mergeServerCapabilities(snapshot.websocket && snapshot.websocket.websocket && snapshot.websocket.websocket.serverCapabilities);
  }

  function serverSupportsCapability(capability) {
    return state.serverCapabilities.indexOf(String(capability || '')) >= 0;
  }

  function validateServerPreflight(testType) {
    var incidentCapture = testType === INCIDENT_CAPTURE_MODE;
    var requiredCapabilities = incidentCapture
      ? INCIDENT_REQUIRED_SERVER_CAPABILITIES
      : REQUIRED_SERVER_CAPABILITIES;
    var missing = requiredCapabilities.filter(function (capability) {
      return !serverSupportsCapability(capability);
    });
    var clientMissing = [];
    if (state.serverDiagnosticSchemaVersion < REQUIRED_DIAGNOSTIC_SCHEMA_VERSION) {
      missing.unshift('diagnostic-schema-v' + REQUIRED_DIAGNOSTIC_SCHEMA_VERSION);
    }
    if (!incidentCapture && (!Shadow || typeof Shadow.run !== 'function')) {
      missing.push('client-shadow-load-engine');
      clientMissing.push('client-shadow-load-engine');
    }
    if ((testType === 'roger-receive' || incidentCapture) && (!Host || typeof Host.rollDiceProduction !== 'function' ||
      typeof Host.getMessageTrace !== 'function')) {
      missing.push('client-production-receive-trace');
      clientMissing.push('client-production-receive-trace');
    }
    var blockingMissing = incidentCapture ? clientMissing : missing;
    state.preflight = {
      checkedAt: Date.now(),
      testType: String(testType || 'test'),
      passed: blockingMissing.length === 0,
      compatibilityPassed: missing.length === 0,
      requiredDiagnosticSchemaVersion: REQUIRED_DIAGNOSTIC_SCHEMA_VERSION,
      advertisedDiagnosticSchemaVersion: state.serverDiagnosticSchemaVersion,
      requiredCapabilities: requiredCapabilities.slice(),
      advertisedCapabilities: state.serverCapabilities.slice(),
      missingCapabilities: missing,
      blockingMissingCapabilities: blockingMissing
    };
    if (!blockingMissing.length) {
      if (missing.length) {
        addEvent('Forhåndskontroll', 'warn',
          'D6 !-fangsten fortsetter uten full serverdiagnostikk; mangler: ' + missing.join(', '),
          0, state.preflight);
        return true;
      }
      addEvent('Forhåndskontroll', 'ok', 'TSim støtter alle testprotokollene', 0, state.preflight);
      return true;
    }
    var detail = 'Test ikke startet. Oppdater VellumOS og restart TSim; mangler: ' + missing.join(', ');
    addEvent('Forhåndskontroll', 'error', detail, 0, state.preflight);
    setStatus('server', 'error', 'Testprotokollen må oppdateres før testen');
    setStatus('dice', 'unknown', 'Ikke kjørt');
    return false;
  }

  function startRogerLoadWindow(label, options) {
    if (!Shadow || typeof Shadow.run !== 'function') return null;
    options = options || {};
    var durationMs = Math.max(1000, Number(options.durationMs) || ROGER_LOAD_DURATION_MS);
    var witnessTailMs = Math.max(500, Number(options.witnessTailMs) || 500);
    var profile = String(options.profile || label || 'load').slice(0, 24);
    var readyResolve;
    var activeResolve;
    var readyPromise = new Promise(function (resolve) { readyResolve = resolve; });
    var activePromise = new Promise(function (resolve) { activeResolve = resolve; });
    var promise = Shadow.run({
      runId: state.runId.slice(-10) + '-' + String(label || 'load').replace(/[^a-z0-9]/gi, '').slice(-8),
      username: diagnosticLoginName() || 'diagnose',
      profile: profile,
      connectionCount: 6,
      rollCount: Math.max(0, Number(options.rollCount) || 0),
      backgroundTrafficEnabled: options.backgroundTrafficEnabled !== false,
      mapLoadEnabled: options.mapLoadEnabled !== false,
      minimumOpenMs: durationMs + witnessTailMs,
      witnessReleasePromise: options.witnessReleasePromise || null,
      witnessReleaseTimeoutMs: Math.max(0, Number(options.witnessReleaseTimeoutMs) || 0),
      witnessTailMs: witnessTailMs,
      scenarioDurationMs: Math.max(0, Number(options.scenarioDurationMs) || 0),
      backgroundUploadBytesPerSecond: 250000,
      backgroundDownloadBytesPerSecond: 1250000,
      backgroundDurationMs: durationMs,
      mapLoadDurationMs: durationMs,
      directionalDurationMs: durationMs,
      directionalIntervalMs: 500,
      directionalTimeoutMs: 7000,
      directionalStallThresholdMs: 1500,
      expectedHostRollCount: Math.max(0, Number(options.expectedHostRollCount) || 0),
      scheduledProbeOffsetsMs: Array.isArray(options.scheduledProbeOffsetsMs)
        ? options.scheduledProbeOffsetsMs.slice()
        : [],
      onReady: function (details) {
        mergeServerCapabilities(details && details.capabilities);
        readyResolve(details || {});
      },
      onLoadStarted: function (details) {
        activeResolve(details || {});
      }
    }).catch(function (error) {
      var failure = { error: cleanMessage(error && error.message || error), failed: true };
      readyResolve(failure);
      activeResolve(failure);
      return { success: false, error: failure.error, openErrors: [failure.error] };
    });
    var ready = Promise.race([
      readyPromise,
      new Promise(function (resolve) {
        root.setTimeout(function () { resolve({ timeout: true }); }, 15000);
      })
    ]);
    var active = Promise.race([
      activePromise,
      new Promise(function (resolve) {
        root.setTimeout(function () { resolve({ timeout: true }); }, 20000);
      })
    ]);
    return { label: label, profile: profile, ready: ready, active: active, promise: promise };
  }

  function compactLoadWindow(label, result) {
    var traffic = result && result.backgroundTraffic || {};
    var mapLoad = result && result.mapServerLoad || {};
    var directional = result && result.directionalProbe || {};
    var serverScenario = result && result.serverScenario || {};
    var directResults = Array.isArray(result && result.directResults) ? result.directResults : [];
    var beforeServer = result && result.beforeStatus && result.beforeStatus.server || {};
    var afterServer = result && result.afterBurstStatus && result.afterBurstStatus.server || {};
    var beforeWs = beforeServer.wsCounters || {};
    var afterWs = afterServer.wsCounters || {};
    var beforeRoll = beforeServer.rollHttp || {};
    var afterRoll = afterServer.rollHttp || {};
    var beforeCorrelation = beforeServer.rollCorrelation && beforeServer.rollCorrelation.totals || {};
    var afterCorrelation = afterServer.rollCorrelation && afterServer.rollCorrelation.totals || {};
    var beforeDelivery = beforeServer.queueDelivery && beforeServer.queueDelivery.totals || {};
    var afterDelivery = afterServer.queueDelivery && afterServer.queueDelivery.totals || {};
    var fileQueueDelta = Core.summarizeFileQueueDelta(
      beforeServer.internalFileHttp,
      afterServer.internalFileHttp,
      diagnosticLoginName()
    );
    function delta(before, after) {
      return Number(after || 0) - Number(before || 0);
    }
    var fileQueueHasErrors = !!(fileQueueDelta.errors &&
      Object.keys(fileQueueDelta.errors.byCode || {}).length);
    return {
      label: String(label || 'load').slice(0, 40),
      profile: String(result && result.profile || label || 'load').slice(0, 24),
      startedAt: Number(result && result.startedAt || 0),
      finishedAt: Number(result && result.finishedAt || 0),
      durationMs: Number(result && result.durationMs || 0),
      success: !!(result && result.success),
      openedConnections: Number(result && result.openedConnections || 0),
      requestedConnections: Number(result && result.requestedConnections || 0),
      shadowRolls: directResults.length,
      shadowRollFailures: directResults.filter(function (item) { return !item.success; }).length,
      fanoutMissing: Array.isArray(result && result.fanoutMissing) ? result.fanoutMissing.length : 0,
      error: cleanMessage(result && result.error),
      openErrors: Array.isArray(result && result.openErrors) ? result.openErrors.slice(0, 12) : [],
      socketErrors: (Array.isArray(result && result.socketErrors) ? result.socketErrors : []).filter(function (item) {
        return item && ((Array.isArray(item.errors) && item.errors.length) || (Array.isArray(item.closes) && item.closes.length));
      }).slice(0, 6),
      network: {
        enabled: !!(result && result.backgroundTrafficEnabled),
        asymmetricSupported: !!traffic.asymmetricSupported,
        unsupportedReason: String(traffic.unsupportedReason || '').slice(0, 100),
        targetUploadMbitPerSecond: Number(traffic.targetUploadMbitPerSecond || traffic.targetMbitPerSecond || 0),
        targetDownloadMbitPerSecond: Number(traffic.targetDownloadMbitPerSecond || 0),
        requestPayloadBytes: Number(traffic.payloadBytes || 0),
        responsePayloadBytes: Number(traffic.requestedResponsePayloadBytes || 0),
        targetMessagesPerSecond: Number(traffic.targetMessagesPerSecond || 0),
        connectionsUsed: Number(traffic.connectionsUsed || 0),
        measuredUpMbitPerSecond: Number(traffic.measuredUpMbitPerSecond || 0),
        measuredDownMbitPerSecond: Number(traffic.measuredDownMbitPerSecond || 0),
        achievedUploadRatio: Number(traffic.achievedUploadRatio || 0),
        achievedDownloadRatio: Number(traffic.achievedDownloadRatio || 0),
        sent: Number(traffic.sent || 0),
        received: Number(traffic.received || 0),
        failed: Number(traffic.failed || 0),
        responseSizeMismatch: Number(traffic.responseSizeMismatch || 0),
        skippedForBacklog: Number(traffic.skippedForBacklog || 0),
        skippedForSchedulerLag: Number(traffic.skippedForSchedulerLag || 0),
        delayedOver3s: Number(traffic.delayedOver3s || 0),
        latencyMs: traffic.latencyMs || null
      },
      mapServerLoad: {
        enabled: !!(result && result.mapLoadEnabled),
        relaySent: Number(mapLoad.relaySent || 0),
        relayFailed: Number(mapLoad.relayFailed || 0),
        fileRequested: Number(mapLoad.fileRequested || 0),
        fileCompleted: Number(mapLoad.fileCompleted || 0),
        fileFailed: Number(mapLoad.fileFailed || 0),
        maxFileInFlight: Number(mapLoad.maxFileInFlight || 0)
      },
      directional: {
        enabled: !!(result && result.directionalProbe),
        supported: !!directional.supported,
        unsupportedReason: String(directional.unsupportedReason || '').slice(0, 120),
        classification: String(directional.classification || '').slice(0, 80),
        connectionsUsed: Number(directional.connectionsUsed || 0),
        intervalMs: Number(directional.intervalMs || 0),
        timeoutMs: Number(directional.timeoutMs || 0),
        stallThresholdMs: Number(directional.stallThresholdMs || 0),
        sent: Number(directional.sent || 0),
        received: Number(directional.received || 0),
        receivedLate: Number(directional.receivedLate || 0),
        failed: Number(directional.failed || 0),
        witnessed: Number(directional.witnessed || 0),
        skippedForBacklog: Number(directional.skippedForBacklog || 0),
        oneWayStalls: Number(directional.oneWayStalls || 0),
        hardOneWayStalls: Number(directional.hardOneWayStalls || 0),
        maxWitnessLeadMs: Number(directional.maxWitnessLeadMs || 0),
        perLane: Array.isArray(directional.perLane) ? directional.perLane.slice(0, 6) : [],
        suspectEvents: Array.isArray(directional.suspectEvents) ? directional.suspectEvents.slice(0, 24) : []
      },
      serverActors: {
        supported: !!serverScenario.supported,
        start: serverScenario.start || null,
        status: serverScenario.status || null,
        stop: serverScenario.stop || null,
        completed: !!(serverScenario.start && serverScenario.start.success &&
          serverScenario.status && serverScenario.status.success &&
          serverScenario.stop && serverScenario.stop.success)
      },
      witnessTail: result && result.witnessTail && result.witnessTail.enabled ? result.witnessTail : null,
      fileQueue: Number(fileQueueDelta.globalRejected || 0) > 0 || fileQueueHasErrors ||
        Number(fileQueueDelta.mkdir && fileQueueDelta.mkdir.failed || 0) > 0 ? fileQueueDelta : null,
      serverDelta: {
        serverRestarted: !!(result && result.beforeStatus && result.afterBurstStatus &&
          Number(result.beforeStatus.runtime && result.beforeStatus.runtime.startedAt || 0) &&
          Number(result.afterBurstStatus.runtime && result.afterBurstStatus.runtime.startedAt || 0) &&
          Number(result.beforeStatus.runtime.startedAt) !== Number(result.afterBurstStatus.runtime.startedAt)),
        diagnosticEchoRequests: delta(beforeWs.diagnosticEchoRequests, afterWs.diagnosticEchoRequests),
        diagnosticEchoBytesIn: delta(beforeWs.diagnosticEchoBytesIn, afterWs.diagnosticEchoBytesIn),
        diagnosticEchoBytesOut: delta(beforeWs.diagnosticEchoBytesOut, afterWs.diagnosticEchoBytesOut),
        diagnosticDirectionalProbes: delta(beforeWs.diagnosticDirectionalProbes, afterWs.diagnosticDirectionalProbes),
        diagnosticDirectionalBytesIn: delta(beforeWs.diagnosticDirectionalBytesIn, afterWs.diagnosticDirectionalBytesIn),
        diagnosticDirectionalBytesOut: delta(beforeWs.diagnosticDirectionalBytesOut, afterWs.diagnosticDirectionalBytesOut),
        diagnosticDirectionalSourceSendFailures: delta(beforeWs.diagnosticDirectionalSourceSendFailures, afterWs.diagnosticDirectionalSourceSendFailures),
        diagnosticDirectionalWitnessesSent: delta(beforeWs.diagnosticDirectionalWitnessesSent, afterWs.diagnosticDirectionalWitnessesSent),
        droppedBackpressure: delta(beforeWs.droppedBackpressure, afterWs.droppedBackpressure),
        droppedSendError: delta(beforeWs.droppedSendError, afterWs.droppedSendError),
        rateLimitedMessages: delta(beforeWs.rateLimitedMessages, afterWs.rateLimitedMessages),
        rateLimitedRelay: delta(beforeWs.rateLimitedRelay, afterWs.rateLimitedRelay),
        rollCompleted: delta(beforeRoll.completed, afterRoll.completed),
        rollErrors: delta(beforeRoll.errors, afterRoll.errors),
        rollTimeouts: delta(beforeRoll.timeouts, afterRoll.timeouts),
        correlationTimeouts: delta(beforeCorrelation.timeouts, afterCorrelation.timeouts),
        correlationErrors: delta(beforeCorrelation.errors, afterCorrelation.errors),
        queueNoMatch: delta(beforeDelivery.noMatch, afterDelivery.noMatch),
        queueSendShortfall: delta(beforeDelivery.sendShortfall, afterDelivery.sendShortfall),
        fileRejected: Number(fileQueueDelta.globalRejected || 0),
        fileRejectedCurrentUser: Number(fileQueueDelta.currentUserRejected || 0),
        fileRejectedOtherUsers: Number(fileQueueDelta.otherUsersRejected || 0),
        fileFailures: fileQueueDelta.errors
          ? Object.keys(fileQueueDelta.errors.byCode || {}).reduce(function (sum, key) {
            return sum + Number(fileQueueDelta.errors.byCode[key] || 0);
          }, 0)
          : 0,
        mkdirFailed: Number(fileQueueDelta.mkdir && fileQueueDelta.mkdir.failed || 0)
      }
    };
  }

  function compactShadowTest(result) {
    if (!result || typeof result !== 'object') return null;
    var compact = compactLoadWindow('siste', result);
    compact.capabilities = Array.isArray(result.capabilities) ? result.capabilities.slice(0, 20) : [];
    compact.fanoutMissingDetails = Array.isArray(result.fanoutMissing) ? result.fanoutMissing.slice(0, 40) : [];
    compact.openErrors = Array.isArray(result.openErrors) ? result.openErrors.slice(0, 12) : [];
    compact.socketErrors = Array.isArray(result.socketErrors) ? result.socketErrors.slice(0, 6) : [];
    compact.directResults = Array.isArray(result.directResults) ? result.directResults.slice(0, 24) : [];
    compact.hostRollEvidence = Array.isArray(result.hostRollEvidence) ? result.hostRollEvidence.slice(-24) : [];
    return compact;
  }

  function recordLoadWindow(label, result) {
    state.shadowTest = result;
    mergeServerCapabilities(result && result.capabilities);
    captureProductionTimeline({
      serverStatus: {
        server: {
          productionTimeline: result && result.afterBurstStatus && result.afterBurstStatus.server &&
            result.afterBurstStatus.server.productionTimeline || null
        }
      }
    });
    correlateShadowEvidence();
    var compact = compactLoadWindow(label, result);
    compact.unsupported = !!(compact.network.enabled && compact.network.unsupportedReason);
    state.loadWindows.push(compact);
    if (state.loadWindows.length > 20) state.loadWindows.shift();
    var traffic = result && result.backgroundTraffic;
    var mapLoad = result && result.mapServerLoad;
    var directional = result && result.directionalProbe;
    var detail = Number(result && result.openedConnections || 0) + '/' + Number(result && result.requestedConnections || 0) + ' kontrollforbindelser';
    if (compact.openErrors.length) detail += '; ' + compact.openErrors[0];
    else if (compact.error) detail += '; ' + compact.error;
    if (traffic && traffic.unsupportedReason) {
      detail += '; nettverksprofil ikke utfort: ' + traffic.unsupportedReason;
    } else if (traffic && traffic.supported) {
      detail += '; ' + Number(traffic.measuredUpMbitPerSecond || 0).toFixed(1) + '/' + Number(traffic.measuredDownMbitPerSecond || 0).toFixed(1) + ' Mbit/s opp/ned';
      if (Number(traffic.delayedOver3s || 0)) detail += '; ' + Number(traffic.delayedOver3s) + ' svar over 3 s';
    }
    if (mapLoad) detail += '; relay ' + Number(mapLoad.relaySent || 0) + '; fillesing ' + Number(mapLoad.fileCompleted || 0);
    if (directional && directional.supported) {
      if (Number(directional.oneWayStalls || 0) > 0) {
        detail += '; ' + Number(directional.oneWayStalls) + ' ensidige mottaksstopp';
      } else if (directional.success) {
        detail += '; retningsprobe OK';
      } else {
        detail += '; retningsprobe ' + String(directional.classification || 'feilet');
      }
    }
    var serverFailures = Number(compact.serverDelta.droppedBackpressure || 0) + Number(compact.serverDelta.droppedSendError || 0) +
      Number(compact.serverDelta.rateLimitedMessages || 0) + Number(compact.serverDelta.rollErrors || 0) +
      Number(compact.serverDelta.rollTimeouts || 0) + Number(compact.serverDelta.correlationTimeouts || 0) +
      Number(compact.serverDelta.queueSendShortfall || 0) +
      Number(compact.serverDelta.diagnosticDirectionalSourceSendFailures || 0) +
      (compact.serverDelta.serverRestarted ? 1 : 0);
    var serverWarnings = Number(compact.serverDelta.fileRejected || 0);
    if (serverFailures > 0) compact.success = false;
    if (!compact.success && !compact.unsupported) {
      state.failedLoadWindows.push(compact);
      if (state.failedLoadWindows.length > 20) state.failedLoadWindows.shift();
    }
    state.loadTotals.windows += 1;
    if (!compact.success) state.loadTotals.failedWindows += 1;
    if (compact.unsupported) state.loadTotals.unsupportedWindows += 1;
    state.loadTotals.delayedResponses += Number(compact.network.delayedOver3s || 0);
    state.loadTotals.trafficFailures += Number(compact.network.failed || 0);
    state.loadTotals.directionalStalls += Number(compact.directional.oneWayStalls || 0);
    state.loadTotals.hardDirectionalStalls += Number(compact.directional.hardOneWayStalls || 0);
    state.loadTotals.fileQueueWarnings += serverWarnings;
    var profileTotals = state.loadTotals.byProfile[compact.profile] || { windows: 0, failed: 0, unsupported: 0, directionalStalls: 0, fileQueueWarnings: 0 };
    profileTotals.windows += 1;
    if (!compact.success) profileTotals.failed += 1;
    if (compact.unsupported) profileTotals.unsupported += 1;
    profileTotals.directionalStalls += Number(compact.directional.oneWayStalls || 0);
    profileTotals.fileQueueWarnings += serverWarnings;
    state.loadTotals.byProfile[compact.profile] = profileTotals;
    if (serverFailures > 0) detail += '; ' + serverFailures + ' serveravvik';
    if (serverWarnings > 0) {
      detail += '; filko avviste ' + serverWarnings + ' (egen bruker ' +
        Number(compact.serverDelta.fileRejectedCurrentUser || 0) + ', andre ' +
        Number(compact.serverDelta.fileRejectedOtherUsers || 0) + ')';
    }
    addEvent('Avsenderbelastning ' + label,
      result && result.success && serverFailures === 0 && serverWarnings === 0 ? 'ok' : 'warn', detail,
      Number(result && result.durationMs || 0), compact);
  }

  async function runQuickDiagnostic() {
    try {
      state.hostInfo = await timed('Appbro', function () { return Host.getInfo(); });
      setStatus('bridge', 'ok', (state.hostInfo && state.hostInfo.name) || 'Svar mottatt');
    } catch (_) {
      setStatus('bridge', 'error', 'Ingen respons');
    }

    try {
      state.subscriptionAck = await timed('Terningabonnement', function () { return Host.subscribeDice(); });
      setStatus('subscription', state.subscriptionAck ? 'ok' : 'error', state.subscriptionAck ? 'Bekreftet av appverten' : 'Ikke bekreftet');
    } catch (_) {
      state.subscriptionAck = false;
      setStatus('subscription', 'error', 'Abonnement feilet');
    }

    await captureSnapshot('forhåndskontroll');
    if (!validateServerPreflight('quick')) return;

    var results = [];
    await captureSnapshot('baseline før kast');
    if (els.includeRolls.checked && !state.stopping) {
      results = results.concat(await runAppProbe('baseline', QUICK_BASELINE_BURST_COUNT));
    }
    await captureSnapshot('baseline etter kast');

    for (var phaseIndex = 0; phaseIndex < LOAD_PROFILES.length && !state.stopping; phaseIndex += 1) {
      results = results.concat(await runQuickLoadPhase(LOAD_PROFILES[phaseIndex]));
    }

    await delay(300);
    await captureSnapshot('etter alle belastningsfaser');
    updateDiceStatus(results);
    render();
  }

  function receiveWitnessSockets(loadResult, marker) {
    var expected = String(marker || '').toUpperCase();
    return (Array.isArray(loadResult && loadResult.queueCounts) ? loadResult.queueCounts : []).filter(function (socket) {
      var observed = socket && socket.observedMarkers || {};
      return Number(observed[expected] || 0) > 0;
    }).map(function (socket) {
      return Number(socket.socket);
    });
  }

  function applyReceiveWitnessEvidence(items, loadResult) {
    (Array.isArray(items) ? items : []).forEach(function (item) {
      var witnessSockets = receiveWitnessSockets(loadResult, item && item.marker);
      item.receivePath = Core.analyzeReceivePath({
        marker: item.marker,
        expectedDice: item.expectedDice,
        sides: item.sides
      }, {
        stages: item.stages,
        response: item.response,
        bridgeResponded: item.bridgeResponded,
        trace: item.hostMessageTrace,
        witnessSockets: witnessSockets
      });
      item.level = item.receivePath.level;
      item.success = item.receivePath.ok;
      addEvent('Mottaksvitne ' + item.scenario, item.receivePath.level,
        witnessSockets.length
          ? witnessSockets.length + ' kontrollforbindelser så resultatet; ' + item.receivePath.classification
          : 'Ingen kontrollforbindelse så resultatet; ' + item.receivePath.classification,
        item.durationMs,
        { marker: item.marker, receivePath: item.receivePath });
    });
  }

  function summarizeAllReceivePathTests() {
    return Core.summarizeReceivePathTests(state.rollTests.filter(function (item) {
      return !!(item && item.receivePath);
    }));
  }

  function updateRogerReceiveStatus() {
    state.receivePathSummary = summarizeAllReceivePathTests();
    var summary = state.receivePathSummary;
    if (!summary.total) {
      setStatus('dice', 'error', 'Ingen produksjonskast ble fullført');
      return;
    }
    if (!summary.failed) {
      setStatus('dice', 'ok', summary.ok + '/' + summary.total + ' produksjonssvar kom tilbake til appen');
      return;
    }
    var firstFailure = summary.firstFailure || {};
    setStatus('dice', 'error', summary.failed + '/' + summary.total + ' mottaksfeil; ' +
      String(firstFailure.classification || 'ukjent svarvei'));
  }

  async function runProductionReceiveTest(template, scenario, options) {
    template = template || ROLL_PROFILES[0];
    options = options || {};
    var profile = makeRollProfile(template, scenario);
    var systemId = String(template.id || 'skokk');
    var characterName = diagnosticCharacterName();
    var sourceName = diagnosticProductionSourceName(systemId, characterName);
    var productionTimeoutMs = Host.getProductionDiceTimeoutMs
      ? Host.getProductionDiceTimeoutMs(systemId)
      : (systemId === 'd6' ? 180000 : 185000);
    var startedAt = Date.now();
    var historyBefore = await Host.getDiceHistory(20).catch(function () { return []; });
    var response = null;
    var rollError = null;
    var bridgeResponded = false;
    try {
      response = await Host.rollDiceProduction(profile.expression, {
        playerName: sourceName,
        rollOptions: diagnosticRollOptions(systemId, characterName),
        timeoutMs: productionTimeoutMs
      });
      bridgeResponded = true;
    } catch (error) {
      rollError = error;
    }

    await delay(response && response.success !== false && !response.isPending ? 250 : 1500);
    var afterResults = await Promise.all([
      Host.getDiceHistory(20).catch(function () { return []; }),
      Host.getDiagnosticSnapshot().catch(function () { return null; })
    ]);
    var historyAfter = afterResults[0];
    var snapshot = afterResults[1];
    if (snapshot) recordSnapshot(snapshot, 'produksjonsmottak ' + scenario);
    var finishedAt = Date.now();
    var stages = Core.analyzeRoll(profile, {
      startedAt: startedAt,
      finishedAt: finishedAt,
      response: response,
      bridgeResponded: bridgeResponded,
      historyBefore: historyBefore,
      historyAfter: historyAfter,
      snapshot: snapshot || state.latestSnapshot || {}
    });
    var trace = Host.getMessageTrace({
      marker: profile.marker,
      sinceAt: startedAt - 1000
    });
    var compactResponse = compactRollResponse(response);
    var receivePath = Core.analyzeReceivePath(profile, {
      stages: stages,
      response: compactResponse,
      bridgeResponded: bridgeResponded,
      trace: trace,
      witnessSockets: []
    });
    var item = {
      at: finishedAt,
      startedAt: startedAt,
      profile: systemId,
      scenario: String(scenario || 'roger-receive'),
      label: template.label + ' produksjonsmottak',
      marker: profile.marker,
      expression: profile.expression,
      expectedDice: profile.expectedDice,
      sides: profile.sides,
      playerName: characterName,
      sourceName: sourceName,
      loginUsername: diagnosticLoginName(),
      transportShape: systemId + '-production-exact',
      productionSystem: systemId,
      productionTiming: true,
      productionTimeoutMs: productionTimeoutMs,
      loadWindowStartedAt: Math.max(0, Number(options.loadWindowStartedAt) || 0),
      scheduledLoadOffsetMs: Math.max(0, Number(options.scheduledLoadOffsetMs) || 0),
      actualLoadOffsetMs: options.loadWindowStartedAt
        ? Math.max(0, startedAt - Number(options.loadWindowStartedAt))
        : 0,
      loadScheduleIndex: Math.max(0, Number(options.loadScheduleIndex) || 0),
      scheduleKind: String(options.scheduleKind || '').slice(0, 20),
      burstIndex: Math.max(0, Number(options.burstIndex) || 0),
      burstSize: Math.max(0, Number(options.burstSize) || 0),
      durationMs: Math.max(0, finishedAt - startedAt),
      success: receivePath.ok,
      pending: !!(response && response.isPending),
      bridgeResponded: bridgeResponded,
      error: cleanMessage(rollError && rollError.message),
      historyBefore: historyBefore.length,
      historyAfter: historyAfter.length,
      response: compactResponse,
      stages: stages,
      hostMessageTrace: trace,
      receivePath: receivePath,
      level: receivePath.level
    };
    state.rollTests.push(item);
    if (state.rollTests.length > MAX_ROLL_TESTS) state.rollTests.shift();
    state.receivePathTests.push(item);
    if (state.receivePathTests.length > 12) state.receivePathTests.shift();
    addEvent(template.label + ' produksjonsmottak', receivePath.level,
      receivePath.classification + ' | ' + stageSummary(item),
      item.durationMs,
      { marker: item.marker, receivePath: receivePath, hostMessageTrace: trace });
    return item;
  }

  function runProductionSkokkReceiveTest(scenario, options) {
    return runProductionReceiveTest(ROLL_PROFILES[0], scenario, options);
  }

  function runProductionD6ReceiveTest(scenario, options) {
    return runProductionReceiveTest(ROLL_PROFILES[2], scenario, options);
  }

  async function runRogerReceiveBurst(scenarioPrefix, scheduleOptions) {
    scheduleOptions = scheduleOptions || {};
    var pending = [];
    for (var index = 0; index < ROGER_RECEIVE_BURST_SIZE && !state.stopping; index += 1) {
      pending.push(runProductionSkokkReceiveTest(String(scenarioPrefix || 'roger-load-burst') + '-' + (index + 1),
        Object.assign({}, scheduleOptions, {
          burstIndex: index + 1,
          burstSize: ROGER_RECEIVE_BURST_SIZE
        })));
      if (index + 1 < ROGER_RECEIVE_BURST_SIZE) await delay(ROGER_RECEIVE_BURST_SPACING_MS);
    }
    return Promise.all(pending);
  }

  function scheduledRogerReceiveRollCount() {
    return ROGER_RECEIVE_LOAD_SCHEDULE.reduce(function (total, entry) {
      return total + (entry.kind === 'burst' ? ROGER_RECEIVE_BURST_SIZE : 1);
    }, 0);
  }

  async function runRogerScheduledReceiveProbe(entry, scheduleIndex, loadWindowStartedAt) {
    await delay(Math.max(0, loadWindowStartedAt + Number(entry.offsetMs || 0) - Date.now()));
    if (state.stopping) return [];
    var scheduleOptions = {
      loadWindowStartedAt: loadWindowStartedAt,
      scheduledLoadOffsetMs: Number(entry.offsetMs || 0),
      loadScheduleIndex: scheduleIndex + 1,
      scheduleKind: entry.kind
    };
    if (entry.kind === 'burst') {
      return runRogerReceiveBurst(entry.label, scheduleOptions);
    }
    return [await runProductionSkokkReceiveTest(entry.label, scheduleOptions)];
  }

  async function runRogerReceiveSchedule(loadWindowStartedAt) {
    var groups = await Promise.all(ROGER_RECEIVE_LOAD_SCHEDULE.map(function (entry, index) {
      return runRogerScheduledReceiveProbe(entry, index, loadWindowStartedAt);
    }));
    return [].concat.apply([], groups);
  }

  async function runRogerReceiveDiagnostic() {
    try {
      state.hostInfo = await timed('Appbro', function () { return Host.getInfo(); });
      setStatus('bridge', 'ok', (state.hostInfo && state.hostInfo.name) || 'Svar mottatt');
    } catch (_) {
      setStatus('bridge', 'error', 'Ingen respons');
    }
    try {
      state.subscriptionAck = await timed('Terningabonnement', function () { return Host.subscribeDice(); });
      setStatus('subscription', state.subscriptionAck ? 'ok' : 'error',
        state.subscriptionAck ? 'Bekreftet av appverten' : 'Ikke bekreftet');
    } catch (_) {
      state.subscriptionAck = false;
      setStatus('subscription', 'error', 'Abonnement feilet');
    }

    await captureSnapshot('forhåndskontroll Roger-mottak');
    if (!validateServerPreflight('roger-receive')) return;
    addEvent('Roger-mottakstest', 'ok',
      'Bruker Skokks produksjonsvei uten diagnosticProfile og venter opptil 185 sekunder', 0);

    await captureSnapshot('før produksjonsbaseline');
    await runProductionSkokkReceiveTest('roger-baseline');
    await captureSnapshot('etter produksjonsbaseline');
    if (state.stopping) {
      updateRogerReceiveStatus();
      return;
    }

    var productionTimeoutMs = Host && typeof Host.getProductionDiceTimeoutMs === 'function'
      ? Host.getProductionDiceTimeoutMs()
      : 185000;
    var witnessReleaseTimeoutMs = productionTimeoutMs + 30000;
    var witnessReleaseResolve;
    var witnessReleased = false;
    var witnessReleasePromise = new Promise(function (resolve) {
      witnessReleaseResolve = resolve;
    });
    function releaseWitnessTail(details) {
      if (witnessReleased) return;
      witnessReleased = true;
      witnessReleaseResolve(Object.assign({ completedAt: Date.now() }, details || {}));
    }

    var loadWindow = startRogerLoadWindow('roger-mottak-kombinert', {
      profile: 'roger-receive',
      durationMs: ROGER_LOAD_DURATION_MS,
      witnessTailMs: ROGER_LOAD_WITNESS_TAIL_MS,
      witnessReleasePromise: witnessReleasePromise,
      witnessReleaseTimeoutMs: witnessReleaseTimeoutMs,
      scenarioDurationMs: ROGER_LOAD_DURATION_MS + witnessReleaseTimeoutMs +
        ROGER_LOAD_WITNESS_TAIL_MS + 15000,
      rollCount: 0,
      expectedHostRollCount: scheduledRogerReceiveRollCount(),
      scheduledProbeOffsetsMs: ROGER_RECEIVE_LOAD_SCHEDULE.map(function (entry) { return entry.offsetMs; }),
      backgroundTrafficEnabled: true,
      mapLoadEnabled: true
    });
    if (!loadWindow) {
      addEvent('Roger-mottakstest', 'error', 'Belastningsmotoren kunne ikke startes', 0);
      setStatus('server', 'error', '2/10 Mbit- og TSim-belastning mangler');
      updateRogerReceiveStatus();
      return;
    }

    var ready = await loadWindow.ready;
    addEvent('Roger-belastning klar', ready && ready.timeout ? 'warn' : 'ok',
      ready && ready.timeout
        ? 'Kontrollforbindelsene ble ikke klare innen 15 sekunder'
        : Number(ready && ready.openedConnections || 0) + ' kontrollforbindelser klare',
      0);
    var active = await loadWindow.active;
    addEvent('Roger-belastning aktiv', active && active.timeout ? 'warn' : 'ok',
      active && active.timeout
        ? 'Belastningsmotoren bekreftet ikke aktiv trafikk innen 20 sekunder'
        : '2/10 Mbit, TSim/Map og retningsprobe er startet',
      0);
    var loadWindowStartedAt = Math.max(0, Number(active && active.at) || Date.now());
    addEvent('Roger-kastplan', 'ok',
      scheduledRogerReceiveRollCount() + ' automatiske kast fra 8 til 38 sekunder inn i belastningen',
      0, {
        loadWindowStartedAt: loadWindowStartedAt,
        schedule: ROGER_RECEIVE_LOAD_SCHEDULE
      });
    var scheduledRollsPromise = state.stopping
      ? Promise.resolve([])
      : runRogerReceiveSchedule(loadWindowStartedAt);
    var scheduledRollsWithRelease = scheduledRollsPromise.then(function (results) {
      releaseWitnessTail({ skipTail: state.stopping, reason: 'scheduled-rolls-complete' });
      return results;
    }, function (error) {
      releaseWitnessTail({ skipTail: state.stopping, reason: 'scheduled-rolls-failed' });
      throw error;
    });
    var completedLoad = await Promise.all([loadWindow.promise, scheduledRollsWithRelease]);
    var loadResult = completedLoad[0];
    var loadedResults = completedLoad[1];
    recordLoadWindow('roger-mottak-kombinert', loadResult);
    applyReceiveWitnessEvidence(loadedResults, loadResult);
    await captureSnapshot('etter Roger-mottakstest');
    updateRogerReceiveStatus();
    state.receivePathSummary = summarizeAllReceivePathTests();
    addEvent('Roger-mottakstest ferdig', state.receivePathSummary.failed ? 'error' : 'ok',
      state.receivePathSummary.ok + '/' + state.receivePathSummary.total + ' svar OK; ' +
      state.receivePathSummary.witnessConfirmedFailures + ' vitnebekreftede mottaksfeil',
      Date.now() - state.startedAt,
      state.receivePathSummary);
    render();
  }

  async function monitorIncidentCapture(rollPromise) {
    var settled = false;
    var samples = 0;
    rollPromise.then(function () { settled = true; }, function () { settled = true; });
    while (!settled && !state.stopping) {
      var outcome = await Promise.race([
        rollPromise.then(function () { return 'roll'; }, function () { return 'roll'; }),
        delay(INCIDENT_CAPTURE_SNAPSHOT_INTERVAL_MS).then(function () { return 'sample'; })
      ]);
      if (outcome === 'roll' || settled || state.stopping) break;
      samples += 1;
      await captureSnapshot('D6 !-fangst venter ' +
        Math.max(1, Math.round((Date.now() - state.startedAt) / 1000)) + ' sek');
    }
    return samples;
  }

  async function runIncidentCaptureDiagnostic() {
    state.activeLoadProfile = 'incident-no-load';
    state.incidentCapture = {
      design: 'd6-incident-capture-v1',
      system: INCIDENT_CAPTURE_SYSTEM,
      startedAt: Date.now(),
      productionRolls: 1,
      syntheticUsers: 0,
      syntheticSockets: 0,
      networkLoadEnabled: false,
      mapLoadEnabled: false,
      fileLoadEnabled: false,
      snapshotIntervalMs: INCIDENT_CAPTURE_SNAPSHOT_INTERVAL_MS,
      monitorSamples: 0,
      status: 'starting'
    };
    try {
      state.hostInfo = await timed('Appbro', function () { return Host.getInfo(); });
      setStatus('bridge', 'ok', (state.hostInfo && state.hostInfo.name) || 'Svar mottatt');
    } catch (_) {
      setStatus('bridge', 'error', 'Ingen respons');
    }
    try {
      state.subscriptionAck = await timed('Terningabonnement', function () { return Host.subscribeDice(); });
      setStatus('subscription', state.subscriptionAck ? 'ok' : 'error',
        state.subscriptionAck ? 'Bekreftet av appverten' : 'Ikke bekreftet');
    } catch (_) {
      state.subscriptionAck = false;
      setStatus('subscription', 'error', 'Abonnement feilet');
    }

    await captureSnapshot('før D6 !-fangst');
    if (!validateServerPreflight(INCIDENT_CAPTURE_MODE)) {
      state.incidentCapture.status = 'preflight-failed';
      state.incidentCapture.finishedAt = Date.now();
      return;
    }
    addEvent('D6 !-fangst', 'ok',
      'Ingen syntetiske brukere eller belastning; ett ordinært D6-produksjonskast', 0,
      state.incidentCapture);
    await captureSnapshot('rett før D6 !-kast');
    if (state.stopping) return;

    state.incidentCapture.status = 'waiting-for-production-result';
    state.incidentCapture.rollStartedAt = Date.now();
    var rollPromise = runProductionD6ReceiveTest('d6-incident-capture');
    var monitorPromise = monitorIncidentCapture(rollPromise);
    var result = await rollPromise;
    state.incidentCapture.monitorSamples = await monitorPromise;
    await captureSnapshot('etter D6 !-kast');
    updateRogerReceiveStatus();
    state.receivePathSummary = summarizeAllReceivePathTests();
    state.incidentCapture.finishedAt = Date.now();
    state.incidentCapture.durationMs = Math.max(0,
      state.incidentCapture.finishedAt - state.incidentCapture.startedAt);
    state.incidentCapture.status = result && result.receivePath && result.receivePath.ok
      ? 'result-returned'
      : 'result-path-failed';
    state.incidentCapture.marker = result && result.marker || '';
    state.incidentCapture.requestId = result && result.receivePath && result.receivePath.expectedRequestId || '';
    state.incidentCapture.classification = result && result.receivePath && result.receivePath.classification || 'unknown';
    addEvent('D6 !-fangst ferdig',
      result && result.receivePath && result.receivePath.ok ? 'ok' : 'error',
      state.incidentCapture.classification + '; rapporten sendes automatisk til GM',
      state.incidentCapture.durationMs,
      state.incidentCapture);
    render();
  }

  async function runAppProbe(scenarioPrefix, burstCount) {
    if (!els.includeRolls.checked || state.stopping) return [];
    var standardPromises = [];
    for (var profileIndex = 0; profileIndex < ROLL_PROFILES.length && !state.stopping; profileIndex += 1) {
      standardPromises.push(runRollTest(ROLL_PROFILES[profileIndex], {
        scenario: scenarioPrefix + '-app',
        characterName: diagnosticCharacterName(),
        settleMs: 80
      }));
      if (profileIndex + 1 < ROLL_PROFILES.length) await delay(120);
    }
    var burstPromise = runRapidSkokkBurst(Math.max(0, Number(burstCount) || 0), scenarioPrefix + '-skokk', 180);
    return (await Promise.all(standardPromises)).concat(await burstPromise);
  }

  async function runQuickLoadPhase(profile) {
    var label = profile.label || profile.id;
    await captureSnapshot('før ' + label);
    var loadWindow = startRogerLoadWindow('kort-' + profile.id, {
      profile: profile.id,
      durationMs: QUICK_PHASE_DURATION_MS,
      rollCount: els.includeRolls.checked ? profile.shadowRolls : 0,
      backgroundTrafficEnabled: profile.backgroundTrafficEnabled,
      mapLoadEnabled: profile.mapLoadEnabled
    });
    if (!loadWindow) {
      recordLoadWindow('kort-' + profile.id, {
        profile: profile.id,
        success: false,
        error: 'Belastningsmotoren er ikke tilgjengelig',
        requestedConnections: 6,
        openedConnections: 0,
        backgroundTrafficEnabled: profile.backgroundTrafficEnabled,
        mapLoadEnabled: profile.mapLoadEnabled
      });
      addEvent('Belastningsfase ' + label, 'error', 'Testen stoppet; 2/10 Mbit-fasen kan ikke hoppes over', 0);
      setStatus('server', 'error', 'Belastningsfasen kunne ikke startes');
      state.stopping = true;
      return [];
    }

    var ready = await loadWindow.ready;
    addEvent('Belastningsfase ' + label + ' klar', ready && ready.timeout ? 'warn' : 'ok', ready && ready.timeout
      ? 'Kontrollforbindelsene ble ikke klare innen 15 sekunder'
      : Number(ready && ready.openedConnections || 0) + ' kontrollforbindelser klare', 0,
      { capabilities: ready && ready.capabilities || [] });
    var burstCount = profile.id === 'combined' ? QUICK_COMBINED_BURST_COUNT : QUICK_PHASE_BURST_COUNT;
    var appProbePromise = runAppProbe(profile.id, burstCount);
    var loadResult = await loadWindow.promise;
    var appResults = await appProbePromise;
    recordLoadWindow('kort-' + profile.id, loadResult);
    await captureSnapshot('etter ' + label);
    return appResults;
  }

  async function runRapidSkokkBurst(count, scenarioPrefix, spacingMs) {
    var pending = [];
    for (var index = 0; index < count && !state.stopping; index += 1) {
      pending.push(runRollTest(ROLL_PROFILES[0], {
        scenario: scenarioPrefix + '-' + (index + 1),
        characterName: diagnosticCharacterName(),
        settleMs: 80
      }));
      if (spacingMs > 0 && index + 1 < count) await delay(spacingMs);
    }
    return Promise.all(pending);
  }

  function lifecycleEventKey(event) {
    if (event && event.id) return 'id:' + String(event.id);
    return [
      String(event && event.source || ''),
      String(event && event.type || ''),
      String(Number(event && event.at) || 0),
      String(Number(event && event.serverStartedAt) || 0),
      String(Number(event && event.pid) || 0)
    ].join('|');
  }

  function recordServerLifecycleEvent(event, visible) {
    event = event && typeof event === 'object' ? event : {};
    var compact = {
      id: String(event.id || '').slice(0, 100),
      source: String(event.source || 'client').slice(0, 40),
      type: String(event.type || 'event').slice(0, 80),
      at: Number(event.at || Date.now()) || Date.now(),
      target: String(event.target || 'tsim').slice(0, 32),
      stage: cleanMessage(event.stage || '').slice(0, 100),
      attempt: Number(event.attempt || 0),
      reason: cleanMessage(event.reason || '').slice(0, 320),
      error: cleanMessage(event.error || '').slice(0, 500),
      pid: Number(event.pid || 0),
      processExited: event.processExited === true,
      code: event.code === null ? null : (isFinite(Number(event.code)) ? Number(event.code) : null),
      signal: String(event.signal || '').slice(0, 80),
      durationMs: Number(event.durationMs || event.outageDurationMs || 0),
      outageStartedAt: Number(event.outageStartedAt || 0),
      previousServerStartedAt: Number(event.previousServerStartedAt || 0),
      serverStartedAt: Number(event.serverStartedAt || 0),
      stdoutLog: String(event.stdoutLog || '').slice(0, 160),
      stderrLog: String(event.stderrLog || '').slice(0, 160),
      probes: (Array.isArray(event.probes) ? event.probes : []).slice(0, 8).map(function (probe) {
        return {
          url: String(probe && probe.url || '').slice(0, 240),
          ok: probe && probe.ok === true,
          statusCode: Number(probe && probe.statusCode || 0),
          elapsedMs: Number(probe && probe.elapsedMs || 0),
          processId: Number(probe && probe.processId || 0),
          startedAt: Number(probe && probe.startedAt || 0),
          error: cleanMessage(probe && probe.error || '').slice(0, 240)
        };
      })
    };
    var key = lifecycleEventKey(compact);
    if (state.serverLifecycleEventKeys[key]) return false;
    state.serverLifecycleEventKeys[key] = true;
    state.serverLifecycleEvents.push(compact);
    if (state.serverLifecycleEvents.length > 200) state.serverLifecycleEvents.shift();
    if (visible) {
      var level = compact.type === 'health-recovered' || compact.type === 'diagnostic-status-recovered' || compact.type === 'startup-healthy'
        ? 'ok'
        : (compact.type === 'health-down' || compact.type === 'startup-unhealthy' || compact.type === 'diagnostic-status-unavailable' ? 'error' : 'warn');
      addEvent('Serverlivslop', level,
        compact.type + (compact.reason || compact.error ? ': ' + (compact.reason || compact.error) : ''),
        compact.durationMs,
        compact);
    }
    return true;
  }

  function markDiagnosticStatusUnavailable(stage, error) {
    state.diagnosticStatusFailureCount += 1;
    if (state.diagnosticStatusFailureSince) return;
    state.diagnosticStatusFailureSince = Date.now();
    recordServerLifecycleEvent({
      source: 'client',
      type: 'diagnostic-status-unavailable',
      at: state.diagnosticStatusFailureSince,
      stage: stage,
      error: error && error.message || String(error || 'Ingen respons')
    }, true);
  }

  function captureProductionTimeline(snapshot) {
    var timeline = snapshot && snapshot.serverStatus && snapshot.serverStatus.server &&
      snapshot.serverStatus.server.productionTimeline || {};
    var events = Array.isArray(timeline.events) ? timeline.events : [];
    events.forEach(function (entry) {
      if (!entry || !entry.event) return;
      var key = String(entry.eventId || entry.clientEventId || [entry.ts, entry.event, entry.correlationId].join('|')).slice(0, 240);
      if (!key || state.productionTimelineEventKeys[key]) return;
      state.productionTimelineEventKeys[key] = true;
      state.productionTimelineEvents.push({
        eventId: String(entry.eventId || '').slice(0, 160),
        ts: Number(entry.ts || 0),
        iso: String(entry.iso || '').slice(0, 40),
        category: String(entry.category || '').slice(0, 30),
        severity: String(entry.severity || '').slice(0, 20),
        source: String(entry.source || '').slice(0, 20),
        event: String(entry.event || '').slice(0, 120),
        correlationId: String(entry.correlationId || '').slice(0, 120),
        username: String(entry.username || '').slice(0, 100),
        browsertag: String(entry.browsertag || '').slice(0, 120),
        connectionId: String(entry.connectionId || '').slice(0, 120),
        details: entry.details && typeof entry.details === 'object' ? entry.details : {}
      });
    });
    if (state.productionTimelineEvents.length > 500) {
      var removed = state.productionTimelineEvents.splice(0, state.productionTimelineEvents.length - 500);
      removed.forEach(function (entry) {
        delete state.productionTimelineEventKeys[String(entry.eventId || [entry.ts, entry.event, entry.correlationId].join('|')).slice(0, 240)];
      });
    }
  }

  function observeServerLifecycle(snapshot, stage) {
    var serverStatus = snapshot && snapshot.serverStatus || {};
    var capturedAt = Number(snapshot && snapshot.capturedAt || Date.now()) || Date.now();
    if (serverStatus.error) {
      markDiagnosticStatusUnavailable(stage, serverStatus.error);
      return;
    }
    if (state.diagnosticStatusFailureSince) {
      recordServerLifecycleEvent({
        source: 'client',
        type: 'diagnostic-status-recovered',
        at: capturedAt,
        stage: stage,
        durationMs: Math.max(0, capturedAt - state.diagnosticStatusFailureSince)
      }, true);
      state.diagnosticStatusFailureSince = 0;
    }

    var runtimeStartedAt = Number(serverStatus.runtime && serverStatus.runtime.startedAt || 0);
    if (runtimeStartedAt && state.lastServerRuntimeStartedAt && runtimeStartedAt !== state.lastServerRuntimeStartedAt) {
      recordServerLifecycleEvent({
        source: 'runtime',
        type: 'server-runtime-changed',
        at: capturedAt,
        stage: stage,
        previousServerStartedAt: state.lastServerRuntimeStartedAt,
        serverStartedAt: runtimeStartedAt
      }, true);
    }
    if (runtimeStartedAt) state.lastServerRuntimeStartedAt = runtimeStartedAt;

    var watchdog = serverStatus.watchdog || {};
    (Array.isArray(watchdog.healthEvents) ? watchdog.healthEvents : []).forEach(function (event) {
      var eventAt = Number(event && event.at || 0);
      if (!eventAt || eventAt < state.startedAt - 1000 || eventAt > Date.now() + 5000) return;
      recordServerLifecycleEvent(Object.assign({}, event, { source: 'watchdog' }), true);
    });
  }

  function recordConnectionLifecycle(snapshot, stage) {
    var websocket = snapshot && snapshot.websocket && snapshot.websocket.websocket || {};
    var disconnectAt = Number(websocket.lastDisconnectAt || 0);
    var connectAt = Number(websocket.lastConnectAt || 0);

    function record(type, at, detail, level) {
      if (!at || at < state.startedAt) return;
      var key = type + ':' + at;
      if (state.connectionLifecycleEventKeys[key]) return;
      state.connectionLifecycleEventKeys[key] = true;
      var event = {
        type: type,
        at: at,
        observedAt: Date.now(),
        stage: cleanMessage(stage || ''),
        detail: cleanMessage(detail || '')
      };
      state.connectionLifecycleEvents.push(event);
      if (state.connectionLifecycleEvents.length > 100) state.connectionLifecycleEvents.shift();
      addEvent(type === 'websocket-disconnect' ? 'WebSocket frakoblet' : 'WebSocket koblet opp igjen',
        level, event.detail, 0, event);
    }

    if (disconnectAt) {
      record('websocket-disconnect', disconnectAt,
        cleanMessage(websocket.lastError || 'Forbindelsen ble brutt'), 'warn');
    }
    var hasPriorDisconnect = state.connectionLifecycleEvents.some(function (event) {
      return event.type === 'websocket-disconnect' && Number(event.at || 0) < connectAt;
    });
    if (connectAt && hasPriorDisconnect) {
      var latestDisconnect = state.connectionLifecycleEvents.filter(function (event) {
        return event.type === 'websocket-disconnect' && Number(event.at || 0) < connectAt;
      }).reduce(function (latest, event) {
        return !latest || Number(event.at || 0) > Number(latest.at || 0) ? event : latest;
      }, null);
      var reconnectDelayMs = latestDisconnect ? Math.max(0, connectAt - Number(latestDisconnect.at || 0)) : 0;
      record('websocket-reconnect', connectAt,
        'Forbindelsen kom tilbake etter ' + reconnectDelayMs + ' ms', 'ok');
    }
  }

  function summarizeConnectionLifecycle() {
    var events = state.connectionLifecycleEvents.slice().sort(function (left, right) {
      return Number(left.at || 0) - Number(right.at || 0);
    });
    var disconnects = events.filter(function (event) { return event.type === 'websocket-disconnect'; });
    var reconnects = events.filter(function (event) { return event.type === 'websocket-reconnect'; });
    var recovered = disconnects.filter(function (disconnect) {
      return reconnects.some(function (reconnect) {
        return Number(reconnect.at || 0) > Number(disconnect.at || 0);
      });
    }).length;
    return {
      disconnects: disconnects.length,
      reconnects: reconnects.length,
      recovered: recovered,
      unrecovered: Math.max(0, disconnects.length - recovered),
      events: events
    };
  }

  async function captureSnapshot(stage) {
    try {
      var snapshot = await timed('WebSocket og server: ' + stage, function () { return Host.getDiagnosticSnapshot(); });
      recordSnapshot(snapshot, stage);
      return snapshot;
    } catch (error) {
      markDiagnosticStatusUnavailable(stage, error);
      setStatus('websocket', 'error', 'Diagnose feilet');
      setStatus('server', 'error', 'Ingen respons');
      return null;
    }
  }

  function correlateShadowEvidence() {
    if (!state.shadowTest || !Array.isArray(state.shadowTest.queueCounts)) return;
    var counts = state.shadowTest.queueCounts;
    var windowStart = Number(state.shadowTest.startedAt || 0) - 1000;
    var windowEnd = Number(state.shadowTest.finishedAt || Date.now()) + 1000;
    state.shadowTest.hostRollEvidence = state.rollTests.filter(function (item) {
      var itemStartedAt = Number(item.startedAt || item.at || 0);
      return itemStartedAt >= windowStart && itemStartedAt <= windowEnd;
    }).map(function (item) {
      var marker = String(item.marker || '').toUpperCase();
      var socketsSeeingMarker = counts.filter(function (socket) {
        return socket && socket.observedMarkers && Number(socket.observedMarkers[marker] || 0) > 0;
      }).map(function (socket) { return socket.socket; });
      var senderFailed = Core.isRollFailure(item);
      return {
        marker: marker,
        profile: item.profile,
        scenario: item.scenario,
        senderFailed: senderFailed,
        controlSocketsSeeingResult: socketsSeeingMarker,
        resultReachedServerRoute: socketsSeeingMarker.length > 0,
        likelyFailureLocation: senderFailed && socketsSeeingMarker.length > 0 ? 'sender-socket-or-local-processing' : ''
      };
    });
  }

  async function startSoakTest() {
    if (state.running) return;
    resetRun(true, 'soak');
    await loadUserInfo(0);
    try {
      state.subscriptionAck = await timed('Terningabonnement', function () { return Host.subscribeDice(); });
    } catch (_) {
      state.subscriptionAck = false;
    }
    await captureSnapshot('forhåndskontroll');
    if (!validateServerPreflight('soak')) {
      await finishRun();
      return;
    }
    var durationMs = Math.max(1, Number(els.durationSelect.value) || 60) * 60 * 1000;
    var endAt = Date.now() + durationMs;
    var rollHeartbeat = els.includeRolls.checked ? runSoakRollHeartbeat(endAt) : Promise.resolve();
    var productionHeartbeat = els.includeRolls.checked ? runSoakProductionReceiveHeartbeat(endAt) : Promise.resolve();
    addEvent('Langtidsprøve', 'ok', 'Startet, avsluttes ' + nowText(endAt), 0);
    try {
      var first = true;
      var cycleIndex = 0;
      while (!state.stopping && Date.now() < endAt) {
        var loadProfile = LOAD_PROFILES[cycleIndex % LOAD_PROFILES.length];
        state.activeLoadProfile = loadProfile.id;
        var loadLabel = 'lang-' + loadProfile.id + '-' + (cycleIndex + 1);
        var loadWindow = startRogerLoadWindow(loadLabel, {
          profile: loadProfile.id,
          durationMs: ROGER_LOAD_DURATION_MS,
          rollCount: els.includeRolls.checked ? loadProfile.shadowRolls : 0,
          backgroundTrafficEnabled: loadProfile.backgroundTrafficEnabled,
          mapLoadEnabled: loadProfile.mapLoadEnabled
        });
        if (!loadWindow) {
          recordLoadWindow(loadLabel, {
            profile: loadProfile.id,
            success: false,
            error: 'Belastningsmotoren er ikke tilgjengelig',
            requestedConnections: 6,
            openedConnections: 0,
            backgroundTrafficEnabled: loadProfile.backgroundTrafficEnabled,
            mapLoadEnabled: loadProfile.mapLoadEnabled
          });
          addEvent('Belastningsfase ' + loadProfile.label, 'error', 'Langtesten stoppet; 2/10 Mbit-fasen kan ikke hoppes over', 0);
          setStatus('server', 'error', 'Belastningsfasen kunne ikke startes');
          state.stopping = true;
          break;
        }
        await loadWindow.ready;
        await runCycle(first, false, loadProfile.id);
        recordLoadWindow(loadLabel, await loadWindow.promise);
        await captureSnapshot('etter ' + loadLabel);
        state.activeLoadProfile = 'idle';
        first = false;
        cycleIndex += 1;
        if (state.stopping || Date.now() >= endAt) break;
        await delay(Math.max(5, Number(els.intervalSelect.value) || 60) * 1000);
      }
    } finally {
      state.activeLoadProfile = 'finished';
      state.stopping = true;
      stopTimer();
      await Promise.all([rollHeartbeat, productionHeartbeat]);
      await finishRun();
    }
  }

  async function runSoakProductionReceiveHeartbeat(endAt) {
    var nextProbeAt = Date.now();
    var probeIndex = 0;
    var productionTimeoutMs = Host.getProductionDiceTimeoutMs ? Host.getProductionDiceTimeoutMs() : 185000;
    while (!state.stopping && Date.now() < endAt) {
      var now = Date.now();
      var activeProfile = String(state.activeLoadProfile || 'idle');
      var underServerLoad = activeProfile === 'tsim' || activeProfile === 'combined';
      if (now < nextProbeAt || !underServerLoad) {
        await delay(Math.min(
          SOAK_PRODUCTION_PROBE_POLL_MS,
          Math.max(50, nextProbeAt > now ? nextProbeAt - now : SOAK_PRODUCTION_PROBE_POLL_MS)
        ));
        continue;
      }
      if (endAt - now <= productionTimeoutMs + 5000) break;
      probeIndex += 1;
      var item = await runProductionSkokkReceiveTest(
        'soak-production-' + activeProfile + '-' + probeIndex
      );
      var recoveryDetail = item.stages && item.stages.recoveryAttempted
        ? (item.stages.recoverySucceeded ? 'recovery lyktes' : 'recovery fullførte ikke')
        : 'direktesvar uten recovery';
      addEvent('Produksjonsprobe under ' + activeProfile, item.receivePath.level,
        item.receivePath.classification + ' | ' + recoveryDetail,
        item.durationMs,
        {
          marker: item.marker,
          recoveryAttempted: !!(item.stages && item.stages.recoveryAttempted),
          recoverySucceeded: !!(item.stages && item.stages.recoverySucceeded),
          recoveryFailed: !!(item.stages && item.stages.recoveryFailed)
        });
      updateDiceStatus([item]);
      render();
      nextProbeAt = Date.now() + SOAK_PRODUCTION_PROBE_INTERVAL_MS;
    }
  }

  async function runSoakRollHeartbeat(endAt) {
    var scheduledDelayMs = 0;
    var previousStartedAt = 0;
    var groupIndex = 0;
    var burstSequence = 0;
    while (!state.stopping && Date.now() < endAt) {
      if (scheduledDelayMs > 0) await delay(scheduledDelayMs);
      if (state.stopping || Date.now() >= endAt) break;
      var burstSize = groupIndex % SOAK_APP_BURST_EVERY_GROUPS === 0 ? SOAK_APP_BURST_SIZE : 1;
      var burstId = '';
      if (burstSize > 1) {
        burstSequence += 1;
        burstId = 'burst-' + burstSequence;
      }
      var pending = [];
      for (var burstIndex = 0; burstIndex < burstSize && !state.stopping && Date.now() < endAt; burstIndex += 1) {
        if (burstIndex > 0) await delay(SOAK_APP_BURST_SPACING_MS);
        if (state.stopping || Date.now() >= endAt) break;
        var probeStartedAt = Date.now();
        var profile = ROLL_PROFILES[state.rollProfileIndex % ROLL_PROFILES.length];
        state.rollProfileIndex += 1;
        pending.push(runRollTest(profile, {
          scenario: 'soak-' + String(state.activeLoadProfile || 'idle'),
          characterName: diagnosticCharacterName(),
          settleMs: 120,
          scheduledDelayMs: burstIndex === 0 ? scheduledDelayMs : SOAK_APP_BURST_SPACING_MS,
          actualIntervalMs: previousStartedAt ? probeStartedAt - previousStartedAt : 0,
          burstId: burstId,
          burstIndex: burstIndex + 1,
          burstSize: burstSize
        }));
        previousStartedAt = probeStartedAt;
      }
      var results = await Promise.all(pending);
      updateDiceStatus(results);
      render();
      groupIndex += 1;
      scheduledDelayMs = nextSoakRollInterval();
    }
  }

  async function runCycle(includeHostInfo, includeRoll, scenario) {
    if (includeHostInfo) {
      try {
        state.hostInfo = await timed('Appbro', function () { return Host.getInfo(); });
        setStatus('bridge', 'ok', (state.hostInfo && state.hostInfo.name) || 'Svar mottatt');
      } catch (_) {
        setStatus('bridge', 'error', 'Ingen respons');
      }
    }

    var snapshot = null;
    try {
      snapshot = await timed('WebSocket og server', function () { return Host.getDiagnosticSnapshot(); });
      recordSnapshot(snapshot, state.soak ? 'langtidsprøve' : 'syklus');
    } catch (error) {
      markDiagnosticStatusUnavailable(state.soak ? 'langtidsprove' : 'syklus', error);
      setStatus('websocket', 'error', 'Diagnose feilet');
      setStatus('subscription', 'error', 'Ukjent');
      setStatus('server', 'error', 'Ingen respons');
    }

    if (includeRoll && !state.stopping) {
      var profiles = state.soak
        ? [ROLL_PROFILES[state.rollProfileIndex % ROLL_PROFILES.length]]
        : ROLL_PROFILES.slice();
      state.rollProfileIndex += profiles.length;
      var cycleResults = [];
      for (var profileIndex = 0; profileIndex < profiles.length && !state.stopping; profileIndex += 1) {
        cycleResults.push(await runRollTest(profiles[profileIndex], {
          scenario: state.soak ? 'soak-' + String(scenario || 'baseline') : 'standard',
          characterName: diagnosticCharacterName(),
          settleMs: 120
        }));
      }
      updateDiceStatus(cycleResults);
    }
    render();
  }

  function recordSnapshot(snapshot, stage) {
    if (!state.firstSnapshot) state.firstSnapshot = snapshot;
    state.latestSnapshot = snapshot;
    captureProductionTimeline(snapshot);
    observeServerLifecycle(snapshot, stage);
    recordConnectionLifecycle(snapshot, stage);
    captureServerCapabilities(snapshot);
    var compact = Core.compactSnapshot(snapshot);
    compact.stage = cleanMessage(stage || 'syklus');
    state.samples.push(compact);
    if (state.samples.length > MAX_SAMPLES) state.samples.splice(0, state.samples.length - MAX_SAMPLES);
    var classified = Core.classifySnapshot(snapshot);
    setStatus('websocket', classified.websocket, classified.detail.websocket);
    setStatus('subscription', classified.subscription, classified.detail.subscription);
    var roleState = compact.connectionState;
    var roleDetail = roleState && roleState.realHasThreePlayersAndGm
      ? '3 ekte spillere + GM observert'
      : (roleState && roleState.syntheticHasThreePlayersAndGm
        ? '3 syntetiske spillere + GM kjører på TSim'
        : (roleState && roleState.authenticatedUsers
          ? roleState.authenticatedUsers + ' brukere; full spilltilstand ikke observert'
          : classified.detail.server));
    var serverLevel = classified.server;
    if (serverLevel === 'ok' && !compact.diagnosticSchemaVersion) {
      serverLevel = 'warn';
      roleDetail = 'Eldre serverkode; restart eller oppdatering kreves før ny test';
    } else if (serverLevel === 'ok' && !serverSupportsCapability('diagnostic-asymmetric-load-v1')) {
      serverLevel = 'warn';
      roleDetail = 'Server mangler 2/10-testprotokollen; oppdater og restart TSim';
    }
    setStatus('server', serverLevel, roleDetail);
  }

  function makeRollProfile(template, scenario) {
    var scenarioTag = String(scenario || 'standard').replace(/[^a-z0-9]+/gi, '').slice(0, 10).toUpperCase();
    state.rollMarkerSequence += 1;
    var marker = 'VDIAG-' + state.runId.slice(-7).toUpperCase() + '-' + template.id.toUpperCase() + '-' + scenarioTag + '-' +
      state.rollMarkerSequence.toString(36).toUpperCase() + '-' + Date.now().toString(36).toUpperCase();
    return {
      id: template.id,
      label: template.label,
      marker: marker,
      expectedDice: template.expectedDice,
      sides: template.sides,
      expression: template.expression(marker)
    };
  }

  function diagnosticLoginName() {
    return cleanMessage(state.userInfo && (state.userInfo.loginUsername || state.userInfo.sessionName || state.userInfo.playerName) || '');
  }

  function diagnosticCharacterName() {
    var login = diagnosticLoginName() || 'spiller';
    return cleanMessage(login + ' Diagnoseperson');
  }

  function diagnosticProductionSourceName(profileId, characterName) {
    var name = cleanMessage(characterName || diagnosticCharacterName());
    if (profileId === 'd6' && isGmUser() && name && !/^GM\(/i.test(name)) {
      return 'GM(' + name + ')';
    }
    return name;
  }

  function diagnosticPlayerName() {
    return diagnosticCharacterName();
  }

  function diagnosticRollOptions(profileId, characterName) {
    if (profileId === 'skokk') {
      return {
        system: 'generelt',
        skipTransform: true,
        characterName: characterName,
        playerName: diagnosticLoginName()
      };
    }
    if (profileId === 'm0') {
      return { system: 'generelt', skipTransform: true };
    }
    if (profileId === 'd6') {
      return {
        characterName: characterName,
        playerName: diagnosticLoginName()
      };
    }
    return {};
  }

  function compactRollResponse(response) {
    if (!response || typeof response !== 'object') return null;
    function textValue(value, limit) {
      if (Array.isArray(value)) return value.slice(0, 20);
      return String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, limit || 600);
    }
    return {
      requestId: response.requestId || '',
      success: response.success !== false,
      isPending: !!response.isPending,
      expression: textValue(response.expression, 240),
      result: textValue(response.result, 400),
      diceRolls: textValue(response.diceRolls, 500),
      calculation: textValue(response.calculation, 700),
      raw: textValue(response.raw, 900),
      playerName: textValue(response.playerName, 100)
    };
  }

  function compactRollFailureEvidence(snapshot, marker) {
    snapshot = snapshot || {};
    var diagnostics = snapshot.rollDiagnostics || {};
    var websocket = snapshot.websocket && snapshot.websocket.websocket || {};
    var expectedMarker = String(marker || '').toUpperCase();
    function belongsToFailure(entry) {
      if (!entry || !expectedMarker) return false;
      return ['marker', 'expression', 'payload', 'raw', 'matchedRaw', 'expectedExpression', 'latestRaw'].some(function (key) {
        return String(entry[key] || '').toUpperCase().indexOf(expectedMarker) >= 0;
      });
    }
    function matchingEntries(entries) {
      return (Array.isArray(entries) ? entries : [])
        .filter(belongsToFailure)
        .slice(-30)
        .map(function (entry) { return Object.assign({}, entry); });
    }
    return {
      capturedAt: Number(snapshot.capturedAt || Date.now()),
      websocket: {
        connected: !!websocket.connected,
        fullySubscribed: !!websocket.fullySubscribed,
        serverConfirmed: !!websocket.serverConfirmed,
        reconnectAttempts: Number(websocket.reconnectAttempts || 0),
        pendingRequests: Number(websocket.pendingRequests || 0),
        lastConnectAt: Number(websocket.lastConnectAt || 0),
        lastDisconnectAt: Number(websocket.lastDisconnectAt || 0),
        lastFullySubscribedAt: Number(websocket.lastFullySubscribedAt || 0),
        lastError: cleanMessage(websocket.lastError || ''),
        serverCapabilities: Array.isArray(websocket.serverCapabilities) ? websocket.serverCapabilities.slice() : []
      },
      appHost: {
        diceRollQueueDepth: Number(diagnostics.appHostDiceRollQueueDepth || 0),
        diceRollQueueOldestMs: Number(diagnostics.appHostDiceRollQueueOldestMs || 0),
        diceRollActiveMs: Number(diagnostics.appHostDiceRollActiveMs || 0),
        embeddedRollCount: Number(diagnostics.embeddedRollCount || 0)
      },
      embedded: matchingEntries(diagnostics.embedded),
      transport: matchingEntries(diagnostics.transport)
    };
  }

  function stageSummary(item) {
    var stages = item && item.stages || {};
    function word(value) { return value ? 'OK' : 'mangler'; }
    return [
      'server ' + word(stages.serverCompleted),
      'direkte ' + (stages.directResultSupported === false ? 'ikke avtalt' : word(stages.directResultReceived)),
      'kø ' + word(stages.queueMessageReceived),
      'behandlet ' + word(stages.queueHandlerCompleted),
      'historikk ' + word(stages.historyStored),
      'appbro ' + word(stages.appBridgeSucceeded),
      'terninger ' + (stages.diceValues ? stages.diceValues.length : 0) + '/' + item.expectedDice
    ].join(' | ');
  }

  function updateDiceStatus(results) {
    results = (results || []).filter(Boolean);
    if (!results.length) return;
    var failures = results.filter(function (item) { return Core.isRollFailure(item); });
    var errors = failures.filter(function (item) { return item.level === 'error'; });
    var warnings = failures.filter(function (item) { return item.level !== 'error'; });
    var okCount = results.length - failures.length;
    var level = errors.length ? 'error' : (warnings.length ? 'warn' : 'ok');
    var failedLabels = errors.concat(warnings).map(function (item) { return item.label; }).join(', ');
    var legacyFallbacks = results.filter(function (item) {
      return item.stages && item.stages.ok && item.stages.directResultSupported === false;
    }).length;
    setStatus('dice', level, failedLabels
      ? (okCount + '/' + results.length + ' OK; sjekk ' + failedLabels)
      : (okCount + '/' + results.length + ' appveier OK' + (legacyFallbacks ? '; eldre køprotokoll' : '')));
  }

  async function runRollTest(template, options) {
    options = options || {};
    var profile = makeRollProfile(template, options.scenario);
    var expression = profile.expression;
    var characterName = cleanMessage(options.characterName || diagnosticPlayerName());
    var startedAt = Date.now();
    var historyBefore = [];
    var historyAfter = [];
    var response = null;
    var rollError = null;
    var bridgeResponded = false;
    var snapshot = null;
    try {
      historyBefore = await Host.getDiceHistory(20).catch(function () { return []; });
      response = await Host.rollDice(expression, {
        playerName: characterName,
        profile: profile.id + '-' + String(options.scenario || 'standard').slice(0, 12),
        rollOptions: diagnosticRollOptions(profile.id, characterName)
      });
      bridgeResponded = true;
    } catch (error) {
      rollError = error;
    }

    await new Promise(function (resolve) { root.setTimeout(resolve, Math.max(20, Number(options.settleMs) || 350)); });
    try {
      var afterResults = await Promise.all([
        Host.getDiceHistory(20).catch(function () { return []; }),
        Host.getDiagnosticSnapshot().catch(function () { return null; })
      ]);
      historyAfter = afterResults[0];
      snapshot = afterResults[1];
      if (snapshot) recordSnapshot(snapshot);
    } catch (_) {
      historyAfter = [];
    }

    var finishedAt = Date.now();
    var trace = Host && typeof Host.getMessageTrace === 'function'
      ? Host.getMessageTrace({ marker: profile.marker, sinceAt: startedAt - 1000 })
      : [];
    var stages = Core.analyzeRoll(profile, {
      startedAt: startedAt,
      finishedAt: finishedAt,
      response: response,
      bridgeResponded: bridgeResponded,
      historyBefore: historyBefore,
      historyAfter: historyAfter,
      snapshot: snapshot || state.latestSnapshot || {}
    });
    var item = {
      at: finishedAt,
      startedAt: startedAt,
      profile: profile.id,
      scenario: String(options.scenario || 'standard'),
      label: profile.label,
      marker: profile.marker,
      expression: expression,
      expectedDice: profile.expectedDice,
      sides: profile.sides,
      playerName: characterName,
      loginUsername: diagnosticLoginName(),
      transportShape: profile.id === 'skokk' ? 'skokk-exact' : (profile.id === 'm0' ? 'm0-exact' : 'd6-minimal'),
      scheduledDelayMs: Math.max(0, Number(options.scheduledDelayMs) || 0),
      actualIntervalMs: Math.max(0, Number(options.actualIntervalMs) || 0),
      burstId: String(options.burstId || '').slice(0, 40),
      burstIndex: Math.max(0, Number(options.burstIndex) || 0),
      burstSize: Math.max(0, Number(options.burstSize) || 0),
      durationMs: Math.max(0, finishedAt - startedAt),
      success: !!(response && response.success !== false),
      pending: !!(response && response.isPending),
      bridgeResponded: bridgeResponded,
      error: cleanMessage(rollError && rollError.message),
      historyBefore: historyBefore.length,
      historyAfter: historyAfter.length,
      response: compactRollResponse(response),
      stages: stages,
      hostMessageTrace: trace,
      level: stages.level
    };
    if (Core.isRollFailure(item)) {
      item.failureEvidence = compactRollFailureEvidence(snapshot || state.latestSnapshot || {}, profile.marker);
    }
    state.rollTests.push(item);
    if (state.rollTests.length > MAX_ROLL_TESTS) state.rollTests.shift();
    addEvent('Appkast ' + profile.label, stages.level,
      rollError ? cleanMessage(rollError.message) + ' | ' + stageSummary(item) : stageSummary(item),
      item.durationMs,
      { marker: profile.marker, stages: stages });
    return item;
  }

  function finishCompletionFeedback() {
    var receiveSummary = state.receivePathSummary || summarizeAllReceivePathTests();
    var failedEvents = state.events.filter(function (item) { return item.level === 'error'; }).length;
    var failedLoads = state.failedLoadWindows.length;
    var failedReceives = Number(receiveSummary && receiveSummary.failed || 0);
    var totalReceives = Number(receiveSummary && receiveSummary.total || 0);
    var okReceives = Number(receiveSummary && receiveSummary.ok || 0);

    if (state.stopping) {
      state.completionStatus = 'warn';
      state.completionMessage = 'Testen ble stoppet før den var ferdig.';
    } else if (state.preflight && state.preflight.passed === false) {
      state.completionStatus = 'error';
      state.completionMessage = 'Testen kunne ikke starte fordi TSim eller testkomponentene må oppdateres.';
    } else if (failedReceives > 0 || failedLoads > 0 || failedEvents > 0) {
      state.completionStatus = 'error';
      state.completionMessage = totalReceives
        ? 'Ferdig med funn: ' + okReceives + ' av ' + totalReceives + ' testkast kom frem.'
        : 'Ferdig med funn: testen registrerte ett eller flere avvik.';
    } else {
      state.completionStatus = 'ok';
      state.completionMessage = totalReceives
        ? 'Ferdig: ' + okReceives + ' av ' + totalReceives + ' testkast kom frem.'
        : 'Ferdig uten registrerte feil.';
    }
    playCompletionPing(state.completionStatus);
  }

  function completionReportSuffix() {
    if (!state.finishedAt) return '';
    if (state.reportStatus === 'sent') return ' Rapporten er sendt til GM.';
    if (state.reportStatus === 'error') return ' Rapporten er lagret lokalt og sendes automatisk på nytt.';
    if (state.reportStatus === 'sending') return ' Rapporten sendes til GM.';
    return '';
  }

  async function finishRun() {
    stopTimer();
    if (Shadow && typeof Shadow.closeAll === 'function') Shadow.closeAll();
    state.running = false;
    state.finishedAt = Date.now();
    state.lastReport = buildReport();
    render();
    await submitCurrentReport(true);
    finishCompletionFeedback();
    render();
  }

  function stopTest() {
    if (!state.running) return;
    state.stopping = true;
    stopTimer();
    if (Shadow && typeof Shadow.closeAll === 'function') Shadow.closeAll();
    if (Host && typeof Host.cancelDiceRequests === 'function') Host.cancelDiceRequests('Test stoppet av bruker');
    addEvent('Test', 'warn', 'Stoppet av bruker', 0);
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      var timer = { id: 0, resolve: resolve, settled: false };
      var timerId = root.setTimeout(function () {
        state.timers.delete(timer);
        if (!timer.settled) {
          timer.settled = true;
          resolve();
        }
      }, ms);
      timer.id = timerId;
      state.timers.add(timer);
    });
  }

  function stopTimer() {
    state.timers.forEach(function (timer) {
      root.clearTimeout(timer.id);
      if (!timer.settled && typeof timer.resolve === 'function') {
        timer.settled = true;
        timer.resolve();
      }
    });
    state.timers.clear();
  }

  function summarizeServerLifecycle() {
    var events = state.serverLifecycleEvents.slice().sort(function (left, right) {
      return Number(left.at || 0) - Number(right.at || 0);
    });
    function count(type) {
      return events.filter(function (event) { return event.type === type; }).length;
    }
    return {
      events: events,
      summary: {
        events: events.length,
        runtimeChanges: count('server-runtime-changed'),
        localHealthFailures: count('health-down'),
        localHealthRecoveries: count('health-recovered'),
        watchdogRestartRequests: count('restart-requested'),
        unhealthyStartupAttempts: count('startup-unhealthy'),
        processExits: count('process-exited'),
        diagnosticStatusInterruptions: count('diagnostic-status-unavailable'),
        diagnosticStatusRecoveries: count('diagnostic-status-recovered'),
        diagnosticStatusFailureCount: state.diagnosticStatusFailureCount,
        maxObservedOutageMs: events.reduce(function (max, event) {
          return Math.max(max, Number(event.durationMs || 0));
        }, 0),
        lastServerRuntimeStartedAt: state.lastServerRuntimeStartedAt
      }
    };
  }

  function buildReport() {
    var rollLedger = Core.compactRollLedger(state.rollTests);
    var rollSummary = Core.summarizeRolls(state.rollTests);
    var receivePathSummary = summarizeAllReceivePathTests();
    state.receivePathSummary = receivePathSummary;
    var networkSummary = Core.summarize(state.samples, {
      startedAt: state.startedAt,
      finishedAt: state.finishedAt || Date.now()
    });
    var serverLifecycle = summarizeServerLifecycle();
    var connectionLifecycle = summarizeConnectionLifecycle();
    var firstServer = state.firstSnapshot && state.firstSnapshot.serverStatus &&
      state.firstSnapshot.serverStatus.server || {};
    var latestServer = state.latestSnapshot && state.latestSnapshot.serverStatus &&
      state.latestSnapshot.serverStatus.server || {};
    var fileQueueSummary = Core.summarizeFileQueueDelta(
      firstServer.internalFileHttp,
      latestServer.internalFileHttp,
      diagnosticLoginName()
    );
    networkSummary.websocketDisconnectEvents = Math.max(
      Number(networkSummary.websocketDisconnectEvents || 0),
      Number(connectionLifecycle.disconnects || 0)
    );
    networkSummary.websocketReconnectEvents = Math.max(
      Number(networkSummary.websocketReconnectEvents || 0),
      Number(connectionLifecycle.reconnects || 0)
    );
    networkSummary.websocketRecoveredDisconnects = Math.max(
      Number(networkSummary.websocketRecoveredDisconnects || 0),
      Number(connectionLifecycle.recovered || 0)
    );
    networkSummary.websocketUnrecoveredDisconnects = Math.max(
      Number(networkSummary.websocketUnrecoveredDisconnects || 0),
      Number(connectionLifecycle.unrecovered || 0)
    );
    networkSummary.serverRestartCount = Math.max(
      Number(networkSummary.serverRestartCount || 0),
      Number(serverLifecycle.summary.runtimeChanges || 0)
    );
    networkSummary.serverRestarted = networkSummary.serverRestartCount > 0;
    networkSummary.localHealthFailures = serverLifecycle.summary.localHealthFailures;
    networkSummary.watchdogRestartRequests = serverLifecycle.summary.watchdogRestartRequests;
    networkSummary.unhealthyStartupAttempts = serverLifecycle.summary.unhealthyStartupAttempts;
    networkSummary.diagnosticStatusInterruptions = serverLifecycle.summary.diagnosticStatusInterruptions;
    networkSummary.diagnosticStatusFailureCount = serverLifecycle.summary.diagnosticStatusFailureCount;
    networkSummary.rollFailures = rollSummary.failed;
    networkSummary.receivePathFailures = receivePathSummary.failed;
    networkSummary.witnessConfirmedReceiveFailures = receivePathSummary.witnessConfirmedFailures;
    networkSummary.loadWindows = Number(state.loadTotals.windows || 0);
    networkSummary.loadWindowFailures = Number(state.loadTotals.failedWindows || 0);
    networkSummary.loadWindowUnsupported = Number(state.loadTotals.unsupportedWindows || 0);
    networkSummary.loadWindowRealFailures = state.failedLoadWindows.length;
    networkSummary.loadWindowsByProfile = state.loadTotals.byProfile;
    networkSummary.shadowTransportFailed = networkSummary.loadWindowFailures > 0;
    networkSummary.backgroundTrafficDelayed = Number(state.loadTotals.delayedResponses || 0);
    networkSummary.backgroundTrafficFailures = Number(state.loadTotals.trafficFailures || 0);
    networkSummary.directionalOneWayStalls = Number(state.loadTotals.directionalStalls || 0);
    networkSummary.directionalHardOneWayStalls = Number(state.loadTotals.hardDirectionalStalls || 0);
    networkSummary.fileQueueRejectionWarnings = Number(state.loadTotals.fileQueueWarnings || 0);
    var incidentCaptureMode = state.mode === INCIDENT_CAPTURE_MODE;
    var report = {
      schema: 'vellum-connection-diagnostics-v2',
      appVersion: APP_VERSION,
      runId: state.runId,
      mode: state.mode,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt || Date.now(),
      durationMs: Math.max(0, (state.finishedAt || Date.now()) - state.startedAt),
      page: {
        online: navigator.onLine !== false,
        visibilityState: document.visibilityState || '',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || ''
      },
      hostInfo: state.hostInfo,
      firstSnapshot: state.firstSnapshot,
      latestSnapshot: state.latestSnapshot,
      serverLifecycle: serverLifecycle,
      connectionLifecycle: connectionLifecycle,
      fileQueueSummary: fileQueueSummary,
      summary: networkSummary,
      rollSummary: rollSummary,
      rollLedger: rollLedger,
      rollFailures: rollLedger.filter(function (item) { return item.failed; }),
      rollFailureDetails: state.rollTests
        .filter(function (item) { return Core.isRollFailure(item); })
        .slice(-20),
      receivePathSummary: receivePathSummary,
      receivePathTests: state.receivePathTests.slice(),
      subscriptionAck: state.subscriptionAck,
      serverCapabilities: state.serverCapabilities.slice(),
      preflight: state.preflight,
      incidentCapture: state.incidentCapture ? Object.assign({}, state.incidentCapture) : null,
      loadProfile: {
        triggeredBySenderTest: !incidentCaptureMode,
        design: incidentCaptureMode ? 'd6-incident-capture-v1-no-load' : 'isolated-phases-v3-server-actors',
        connections: incidentCaptureMode ? 0 : 6,
        quickWindowMs: incidentCaptureMode ? 0 : QUICK_PHASE_DURATION_MS,
        soakWindowMs: incidentCaptureMode ? 0 : ROGER_LOAD_DURATION_MS,
        uploadMbitPerSecond: incidentCaptureMode ? 0 : 2,
        downloadMbitPerSecond: incidentCaptureMode ? 0 : 10,
        uploadMessageBytes: incidentCaptureMode ? 0 : 4096,
        downloadMessageBytes: incidentCaptureMode ? 0 : 20480,
        targetMessagesPerSecond: incidentCaptureMode ? 0 : 61,
        serverActors: incidentCaptureMode ? {
          enabled: false,
          players: 0,
          gameMasters: 0,
          appsPerUser: 0,
          workloads: [],
          userDataAccess: false
        } : {
          capability: 'diagnostic-multiuser-load-v1',
          players: 3,
          gameMasters: 1,
          appsPerUser: 2,
          workloads: ['map-relay', 'file-queue', 'roll-queue'],
          userDataAccess: false
        },
        productionReceiveProbe: {
          enabled: state.mode === 'roger-receive' || state.mode === 'soak' || incidentCaptureMode,
          system: incidentCaptureMode ? INCIDENT_CAPTURE_SYSTEM : 'skokk',
          exactSkokkPayload: !incidentCaptureMode,
          exactD6Payload: incidentCaptureMode,
          diagnosticProfileOmitted: true,
          appTimeoutMs: Host && typeof Host.getProductionDiceTimeoutMs === 'function'
            ? Host.getProductionDiceTimeoutMs(incidentCaptureMode ? INCIDENT_CAPTURE_SYSTEM : 'skokk')
            : (incidentCaptureMode ? 180000 : 185000),
          recoveryWaitEnabled: true,
          recoveryAttemptsObserved: receivePathSummary.recoveryAttempts,
          recoverySucceeded: receivePathSummary.recoverySucceeded,
          recoveryFailed: receivePathSummary.recoveryFailed,
          baselineRolls: 1,
          loadedSingleRolls: incidentCaptureMode ? 0 : ROGER_RECEIVE_LOAD_SCHEDULE.filter(function (entry) {
            return entry.kind === 'single';
          }).length,
          loadedBurstRolls: incidentCaptureMode ? 0 : ROGER_RECEIVE_LOAD_SCHEDULE.filter(function (entry) {
            return entry.kind === 'burst';
          }).length * ROGER_RECEIVE_BURST_SIZE,
          loadedScheduledRolls: incidentCaptureMode ? 0 : scheduledRogerReceiveRollCount(),
          loadDurationMs: incidentCaptureMode ? 0 : ROGER_LOAD_DURATION_MS,
          witnessTailMs: incidentCaptureMode ? 0 : ROGER_LOAD_WITNESS_TAIL_MS,
          witnessTailStartsAfterLastRoll: !incidentCaptureMode,
          witnessReleaseTimeoutMs: incidentCaptureMode ? 0 : (Host && typeof Host.getProductionDiceTimeoutMs === 'function'
            ? Host.getProductionDiceTimeoutMs()
            : 185000) + 30000,
          loadSchedule: incidentCaptureMode ? [] : ROGER_RECEIVE_LOAD_SCHEDULE.map(function (entry) {
            return {
              offsetMs: entry.offsetMs,
              kind: entry.kind,
              rolls: entry.kind === 'burst' ? ROGER_RECEIVE_BURST_SIZE : 1
            };
          }),
          loadedBurstSpacingMs: incidentCaptureMode ? 0 : ROGER_RECEIVE_BURST_SPACING_MS,
          soakIntervalMs: incidentCaptureMode ? 0 : SOAK_PRODUCTION_PROBE_INTERVAL_MS,
          soakUnderProfiles: incidentCaptureMode ? [] : ['tsim', 'combined'],
          hostMessageTrace: true,
          independentWitnessSockets: incidentCaptureMode ? 0 : 6
        },
        directionalProbe: {
          enabled: !incidentCaptureMode,
          capability: 'diagnostic-directional-probe-v1',
          intervalMs: 500,
          timeoutMs: 7000,
          stallThresholdMs: 1500,
          witnessesOnOtherConnections: true
        },
        appRollSchedule: {
          strategy: incidentCaptureMode ? 'single-production-roll' : 'seeded-jitter-v1',
          minimumIntervalMs: incidentCaptureMode ? 0 : SOAK_APP_ROLL_MIN_INTERVAL_MS,
          maximumIntervalMs: incidentCaptureMode ? 0 : SOAK_APP_ROLL_MAX_INTERVAL_MS,
          burstEveryGroups: incidentCaptureMode ? 0 : SOAK_APP_BURST_EVERY_GROUPS,
          burstSize: incidentCaptureMode ? 0 : SOAK_APP_BURST_SIZE,
          burstSpacingMs: incidentCaptureMode ? 0 : SOAK_APP_BURST_SPACING_MS
        },
        phases: incidentCaptureMode ? [] : LOAD_PROFILES.map(function (profile) {
          return {
            id: profile.id,
            backgroundTraffic: profile.backgroundTrafficEnabled,
            mapFileAndRelayTraffic: profile.mapLoadEnabled,
            shadowRolls: profile.shadowRolls
          };
        })
      },
      loadWindows: state.loadWindows.slice(),
      failedLoadWindows: state.failedLoadWindows.slice(),
      shadowTest: compactShadowTest(state.shadowTest),
      samples: state.samples.slice(),
      rollTests: state.rollTests.slice(-120),
      events: state.events.slice(),
      productionTimeline: state.productionTimelineEvents.slice()
    };
    return Core.fitReport(report, REPORT_BUILD_LIMIT_CHARS);
  }

  function utf8ByteLength(text) {
    text = String(text || '');
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).length;
    return unescape(encodeURIComponent(text)).length;
  }

  function reportAdvertisesCapability(report, capability) {
    return Array.isArray(report && report.serverCapabilities) && report.serverCapabilities.indexOf(capability) >= 0;
  }

  async function prepareReportSubmission(report) {
    var serialized = JSON.stringify(report || {});
    var originalBytes = utf8ByteLength(serialized);
    var supportsBrotli = serverSupportsCapability(REPORT_BROTLI_CAPABILITY) ||
      reportAdvertisesCapability(report, REPORT_BROTLI_CAPABILITY);
    if (supportsBrotli && Host && typeof Host.compressText === 'function') {
      try {
        var compressed = await Host.compressText(serialized);
        var envelope = {
          schema: 'vellum-diagnostic-report-transport-v1',
          encoding: 'br+base64',
          originalBytes: originalBytes,
          compressedBytes: Number(compressed.size || 0),
          payload: String(compressed.base64 || '')
        };
        var envelopeBytes = utf8ByteLength(JSON.stringify(envelope));
        if (envelope.payload && envelope.compressedBytes > 0 && envelopeBytes <= REPORT_WIRE_LIMIT_BYTES && envelopeBytes < originalBytes) {
          return { payload: envelope, encoding: 'br+base64', wireBytes: envelopeBytes, originalBytes: originalBytes };
        }
      } catch (_) {
        // A bounded JSON fallback still lets reports reach older or partially loaded hosts.
      }
    }

    var fallback = Core.fitReport(JSON.parse(serialized), REPORT_RAW_FALLBACK_BYTES);
    var fallbackBytes = utf8ByteLength(JSON.stringify(fallback));
    if (fallbackBytes > REPORT_WIRE_LIMIT_BYTES) throw new Error('Rapporten kunne ikke reduseres til sikker sendestørrelse');
    return { payload: fallback, encoding: 'json', wireBytes: fallbackBytes, originalBytes: originalBytes };
  }

  async function submitReport(report) {
    var prepared = await prepareReportSubmission(report);
    var result = await Host.submitReport(prepared.payload);
    if (!result || result.durable !== true) {
      throw new Error('Serveren bekreftet ikke varig rapportlagring');
    }
    return { result: result || {}, transport: prepared };
  }

  async function submitCurrentReport(automatic) {
    if (state.running || state.sendingReport) return;
    var report = state.lastReport || buildReport();
    state.lastReport = report;
    state.sendingReport = true;
    state.reportStatus = 'sending';
    state.reportMessage = 'Sender rapport til GM ...';
    render();
    try {
      var submitted = await submitReport(report);
      var result = submitted.result;
      state.reportId = result.reportId || '';
      state.reportStatus = 'sent';
      var transportLabel = submitted.transport.encoding === 'br+base64' ? 'Brotli' : 'JSON';
      state.reportMessage = (state.reportId ? 'Rapport sendt til GM: ' + state.reportId : 'Rapport sendt til GM') +
        ' (' + transportLabel + ', ' + Math.ceil(submitted.transport.wireBytes / 1024) + ' KiB)';
      state.reportRetryAttempts = 0;
      stopReportRetryTimer();
      removePendingReport(report.runId);
      addEvent('Rapport', 'ok', (state.reportId || 'Mottatt av server') + '; ' + transportLabel +
        ' ' + submitted.transport.wireBytes + '/' + submitted.transport.originalBytes + ' byte', 0);
      if (isGmUser() && els.gmReportsDialog.open) refreshGmReports();
    } catch (error) {
      queuePendingReport(report);
      state.reportStatus = 'error';
      state.reportMessage = 'Ikke sendt. Nytt forsøk skjer automatisk.';
      addEvent('Rapport', automatic ? 'warn' : 'error', 'Lagret lokalt: ' + (error && error.message || String(error)), 0);
      schedulePendingReportRetry();
    } finally {
      state.sendingReport = false;
    }
    render();
  }

  function stopClientMatrixTimer() {
    if (state.clientMatrixTimer) root.clearTimeout(state.clientMatrixTimer);
    state.clientMatrixTimer = null;
  }

  function scheduleClientMatrixRefresh(delayMs) {
    stopClientMatrixTimer();
    if (!isGmUser() || state.clientMatrixRefreshMs <= 0) return;
    var delay = Math.max(250, Number(delayMs) || state.clientMatrixRefreshMs);
    if (document.visibilityState === 'hidden') delay = Math.max(delay, 15000);
    state.clientMatrixTimer = root.setTimeout(function () {
      state.clientMatrixTimer = null;
      refreshClientMatrix(false);
    }, delay);
  }

  function updateClientMatrixAvailability() {
    var enabled = isGmUser();
    els.clientMatrixBand.hidden = !enabled;
    var shell = document.querySelector('.app-shell');
    if (shell) shell.classList.toggle('has-client-matrix', enabled);
    if (!enabled) {
      stopClientMatrixTimer();
      state.clientMatrix = null;
      state.clientMatrixError = '';
      state.clientMatrixTraffic = {};
      return;
    }
    renderClientMatrix();
    if (!state.clientMatrix && !state.clientMatrixLoading) refreshClientMatrix(false);
    else scheduleClientMatrixRefresh();
  }

  function attachClientMatrixRates(matrix) {
    matrix = matrix && typeof matrix === 'object' ? matrix : {};
    var capturedAt = Math.max(0, Number(matrix.capturedAt) || Date.now());
    var roomId = String(matrix.roomId || '__lobby__');
    var previous = state.clientMatrixTraffic || {};
    var next = {};
    var rows = (Array.isArray(matrix.rows) ? matrix.rows : []).map(function (source) {
      var row = source && typeof source === 'object' ? source : {};
      var id = roomId + '|' + String(row.id || row.username || row.userId || 'unknown').toLowerCase();
      var traffic = row.traffic && typeof row.traffic === 'object' ? row.traffic : {};
      var fromClientBytes = Math.max(0, Number(traffic.fromClientBytes) || 0);
      var toClientBytes = Math.max(0, Number(traffic.toClientBytes) || 0);
      var prior = previous[id];
      var elapsedMs = prior ? Math.max(1, capturedAt - Number(prior.capturedAt || 0)) : 0;
      var fromClientRate = prior && fromClientBytes >= Number(prior.fromClientBytes || 0)
        ? (fromClientBytes - Number(prior.fromClientBytes || 0)) * 1000 / elapsedMs
        : 0;
      var toClientRate = prior && toClientBytes >= Number(prior.toClientBytes || 0)
        ? (toClientBytes - Number(prior.toClientBytes || 0)) * 1000 / elapsedMs
        : 0;
      next[id] = {
        capturedAt: capturedAt,
        fromClientBytes: fromClientBytes,
        toClientBytes: toClientBytes
      };
      return Object.assign({}, row, {
        rates: {
          incomingBytesPerSecond: toClientRate,
          outgoingBytesPerSecond: fromClientRate
        }
      });
    });
    state.clientMatrixTraffic = next;
    return Object.assign({}, matrix, { capturedAt: capturedAt, roomId: roomId, rows: rows });
  }

  async function refreshClientMatrix(manual) {
    if (!isGmUser() || state.clientMatrixLoading) return;
    stopClientMatrixTimer();
    state.clientMatrixLoading = true;
    state.clientMatrixError = '';
    renderClientMatrix();
    try {
      if (!Host || typeof Host.getClientMatrix !== 'function') {
        throw new Error('Klientmatrisen er ikke tilgjengelig i denne VellumOS-versjonen');
      }
      var matrix = await Host.getClientMatrix();
      if (!matrix || matrix.schema !== 'tsim-client-matrix-v1' || !Array.isArray(matrix.rows)) {
        throw new Error('TSim returnerte et ugyldig matrisesvar');
      }
      state.clientMatrix = attachClientMatrixRates(matrix);
    } catch (error) {
      state.clientMatrixError = cleanMessage(error && error.message || error) || 'Kunne ikke hente klientmatrisen';
      if (manual) addEvent('Klientmatrise', 'warn', state.clientMatrixError, 0);
    } finally {
      state.clientMatrixLoading = false;
      renderClientMatrix();
      scheduleClientMatrixRefresh();
    }
  }

  function formatTrafficRate(value) {
    var bytes = Math.max(0, Number(value) || 0);
    if (bytes < 1024) return Math.round(bytes) + ' B/s';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KiB/s';
    return (bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0) + ' MiB/s';
  }

  function formatByteTotal(value) {
    var bytes = Math.max(0, Number(value) || 0);
    if (bytes < 1024) return Math.round(bytes) + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MiB';
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GiB';
  }

  function clientMatrixSortValue(row, key) {
    var latency = row.latency || {};
    var ack = row.ack || {};
    var loss = row.loss || {};
    var rates = row.rates || {};
    if (key === 'username') return String(row.username || row.userId || '').toLocaleLowerCase('nb-NO');
    if (key === 'online') return row.online ? 1 : 0;
    if (key === 'latency') return Number(latency.samples || 0) ? Number(latency.averageMs || 0) : -1;
    if (key === 'ack') return Number(ack.samples || 0) ? Number(ack.averageMs || 0) : -1;
    if (key === 'reconnects') return Number(row.reconnects || 0);
    if (key === 'lost') return Number(loss.messages || 0);
    if (key === 'incoming') return Number(rates.incomingBytesPerSecond || 0);
    if (key === 'outgoing') return Number(rates.outgoingBytesPerSecond || 0);
    return 0;
  }

  function clientMatrixValueClass(value, warningAt, errorAt) {
    var number = Number(value) || 0;
    if (number >= errorAt) return 'matrix-value error';
    if (number >= warningAt) return 'matrix-value warn';
    return 'matrix-value';
  }

  function renderClientMatrix() {
    if (!els.clientMatrixBand) return;
    var matrix = state.clientMatrix;
    var rows = matrix && Array.isArray(matrix.rows) ? matrix.rows.slice() : [];
    var direction = state.clientMatrixSortDirection < 0 ? -1 : 1;
    var key = state.clientMatrixSortKey;
    rows.sort(function (left, right) {
      var leftValue = clientMatrixSortValue(left, key);
      var rightValue = clientMatrixSortValue(right, key);
      var compared = typeof leftValue === 'string'
        ? leftValue.localeCompare(String(rightValue), 'nb-NO')
        : Number(leftValue) - Number(rightValue);
      if (compared) return compared * direction;
      return String(left.username || left.userId || '').localeCompare(
        String(right.username || right.userId || ''),
        'nb-NO'
      );
    });

    els.clientMatrixBand.querySelectorAll('th[aria-sort]').forEach(function (header) {
      var button = header.querySelector('[data-matrix-sort]');
      var headerKey = button && button.getAttribute('data-matrix-sort');
      header.setAttribute('aria-sort', headerKey === key
        ? (direction < 0 ? 'descending' : 'ascending')
        : 'none');
    });

    if (state.clientMatrixLoading) {
      els.clientMatrixStatus.textContent = 'Oppdaterer ...';
      els.clientMatrixStatus.className = 'loading';
    } else if (state.clientMatrixError) {
      els.clientMatrixStatus.textContent = state.clientMatrixError;
      els.clientMatrixStatus.className = 'error';
    } else if (matrix) {
      var roomLabel = matrix.roomId === '__lobby__' ? 'lobby' : matrix.roomId;
      els.clientMatrixStatus.textContent = rows.length + (rows.length === 1 ? ' klient' : ' klienter') +
        ' - ' + roomLabel + ' - ' + nowText(matrix.capturedAt) +
        (state.clientMatrixRefreshMs > 0 ? '' : ' - pause');
      els.clientMatrixStatus.className = '';
    } else {
      els.clientMatrixStatus.textContent = 'Venter';
      els.clientMatrixStatus.className = '';
    }
    els.refreshClientMatrixBtn.disabled = state.clientMatrixLoading || !isGmUser();

    if (!rows.length) {
      els.clientMatrixRows.innerHTML = '<tr class="empty-row"><td colspan="8">' +
        (state.clientMatrixLoading ? 'Henter klientdata ...' : 'Ingen klientdata') +
        '</td></tr>';
      return;
    }

    els.clientMatrixRows.innerHTML = rows.map(function (row) {
      var latency = row.latency || {};
      var ack = row.ack || {};
      var loss = row.loss || {};
      var traffic = row.traffic || {};
      var rates = row.rates || {};
      var lost = Number(loss.messages || 0);
      var pendingAcks = Number(row.pendingAcks || 0);
      var latencyAverage = Number(latency.averageMs || 0);
      var ackAverage = Number(ack.averageMs || 0);
      var statusClass = !row.online || lost >= 4 || latencyAverage >= 500 || ackAverage >= 3000
        ? 'error'
        : (lost > 0 || pendingAcks > 0 || latencyAverage >= 150 || ackAverage >= 750 ? 'warn' : 'ok');
      var statusText = row.online
        ? (Number(row.activeConnections || 0) > 1 ? 'Tilkoblet x' + row.activeConnections : 'Tilkoblet')
        : 'Frakoblet';
      var statusTitle = statusText +
        '; ' + Number(row.subscribedConnections || 0) + ' abonnert' +
        (row.lastDisconnectReason ? '; siste brudd: ' + row.lastDisconnectReason : '');
      var latencyText = Number(latency.samples || 0) ? latencyAverage + ' ms' : '-';
      var latencyTitle = Number(latency.samples || 0)
        ? 'RTT gjennomsnitt ' + latencyAverage + ' ms; siste ' + Number(latency.lastMs || 0) +
          ' ms; maks ' + Number(latency.maxMs || 0) + ' ms; ' + Number(latency.samples || 0) + ' svar'
        : 'Ingen heartbeat-måling ennå';
      var ackText = Number(ack.samples || 0) ? ackAverage + ' ms' : '-';
      var ackKinds = ack.byKind || {};
      var ackTitle = Number(ack.samples || 0)
        ? 'ACK gjennomsnitt ' + ackAverage + ' ms; siste ' + Number(ack.lastMs || 0) +
          ' ms; maks ' + Number(ack.maxMs || 0) + ' ms; kø ' + Number(ackKinds.queue || 0) +
          '; overlay ' + Number(ackKinds['reliable-relay'] || 0) +
          '; terning ' + Number(ackKinds['roll-result'] || 0)
        : 'Ingen ACK-måling ennå';
      if (pendingAcks) ackTitle += '; ' + pendingAcks + ' venter';
      var lossTitle = lost + ' observerte tap; ' + Number(loss.retries || 0) +
        ' sendinger gjentatt; ' + formatByteTotal(loss.bytes || 0) + ' forkastet';
      var incomingTitle = 'Til spilleren: ' + formatByteTotal(traffic.toClientBytes || 0) +
        ' i ' + Number(traffic.toClientMessages || 0) + ' meldinger';
      var outgoingTitle = 'Fra spilleren: ' + formatByteTotal(traffic.fromClientBytes || 0) +
        ' i ' + Number(traffic.fromClientMessages || 0) + ' meldinger';
      return '<tr>' +
        '<td title="' + escapeHtml(statusTitle) + '"><span class="matrix-connection">' +
        '<span class="status-dot ' + escapeHtml(statusClass) + '"></span>' +
        '<span>' + escapeHtml(statusText) + '</span></span></td>' +
        '<td title="' + escapeHtml(row.username || row.userId || '') + '"><span class="matrix-user">' +
        '<span class="matrix-user-name">' + escapeHtml(row.username || row.userId || 'Ukjent') + '</span>' +
        '<span class="matrix-role">' + (row.isGM ? 'GM' : 'spiller') + '</span></span></td>' +
        '<td class="' + escapeHtml(clientMatrixValueClass(latencyAverage, 150, 500)) +
        '" title="' + escapeHtml(latencyTitle) + '">' + escapeHtml(latencyText) + '</td>' +
        '<td class="' + escapeHtml(clientMatrixValueClass(ackAverage, 750, 3000)) +
        '" title="' + escapeHtml(ackTitle) + '">' + escapeHtml(ackText) + '</td>' +
        '<td class="' + escapeHtml(clientMatrixValueClass(row.reconnects, 1, 4)) +
        '" title="' + Number(row.disconnects || 0) + ' frakoblinger">' + Number(row.reconnects || 0) + '</td>' +
        '<td class="' + escapeHtml(clientMatrixValueClass(lost, 1, 4)) +
        '" title="' + escapeHtml(lossTitle) + '">' + lost + '</td>' +
        '<td title="' + escapeHtml(incomingTitle) + '">' +
        escapeHtml(formatTrafficRate(rates.incomingBytesPerSecond || 0)) + '</td>' +
        '<td title="' + escapeHtml(outgoingTitle) + '">' +
        escapeHtml(formatTrafficRate(rates.outgoingBytesPerSecond || 0)) + '</td>' +
        '</tr>';
    }).join('');
  }

  function isGmUser() {
    return !!(state.userInfo && (state.userInfo.isGM || state.userInfo.isSL));
  }

  function openGmReports() {
    if (!isGmUser()) return;
    if (typeof els.gmReportsDialog.showModal === 'function') els.gmReportsDialog.showModal();
    else els.gmReportsDialog.setAttribute('open', '');
    refreshGmReports();
  }

  function closeGmReports() {
    if (typeof els.gmReportsDialog.close === 'function') els.gmReportsDialog.close();
    else els.gmReportsDialog.removeAttribute('open');
  }

  async function refreshGmReports() {
    if (!isGmUser()) return;
    els.gmReportError.textContent = '';
    els.refreshReportsBtn.disabled = true;
    try {
      state.gmReports = await Host.listReports();
      renderGmReports();
    } catch (error) {
      els.gmReportError.textContent = error && error.message || String(error);
    } finally {
      els.refreshReportsBtn.disabled = false;
    }
  }

  function renderGmReports() {
    var reports = Array.isArray(state.gmReports) ? state.gmReports : [];
    els.gmReportCount.textContent = reports.length + (reports.length === 1 ? ' rapport' : ' rapporter');
    if (!reports.length) {
      els.gmReportRows.innerHTML = '<tr class="empty-row"><td colspan="5">Ingen rapporter</td></tr>';
      return;
    }
    els.gmReportRows.innerHTML = reports.map(function (report) {
      var summary = report.summary || {};
      var failures = Number(summary.failedPings || 0) +
        Math.max(Number(summary.disconnected || 0), Number(summary.websocketDisconnectEvents || 0)) +
        Number(summary.unsubscribed || 0) +
        Number(summary.rollFailures || 0) + Number(summary.receivePathFailures || 0) +
        Number(summary.loadWindowFailures || 0) + Number(summary.backgroundTrafficFailures || 0);
      var result = failures > 0 ? failures + ' avvik' : 'OK';
      var modeLabel = report.mode === 'soak'
        ? 'Lang'
        : (report.mode === 'roger-receive'
          ? 'Roger-mottak'
          : (report.mode === INCIDENT_CAPTURE_MODE ? 'D6 !' : 'Kort'));
      return '<tr>' +
        '<td title="' + escapeHtml(dateTimeText(report.receivedAt)) + '">' + escapeHtml(nowText(report.receivedAt)) + '</td>' +
        '<td title="' + escapeHtml(report.username || report.userId || '') + '">' + escapeHtml(report.username || report.userId || 'Ukjent') + '</td>' +
        '<td>' + escapeHtml(modeLabel) + '</td>' +
        '<td>' + escapeHtml(result) + '</td>' +
        '<td><div class="gm-report-row-actions">' +
        '<button type="button" data-report-action="open" data-report-id="' + escapeHtml(report.id) + '">Åpne</button>' +
        '<button type="button" data-report-action="export" data-report-id="' + escapeHtml(report.id) + '"' +
        (state.exportingReportId ? ' disabled' : '') + '>' +
        (state.exportingReportId === report.id ? 'Lagrer ...' : 'Lagre') + '</button>' +
        '</div></td>' +
        '</tr>';
    }).join('');
  }

  async function openGmReport(reportId) {
    if (!reportId) return;
    els.gmReportError.textContent = '';
    els.gmReportDetail.textContent = 'Laster ' + reportId + ' ...';
    try {
      var stored = await Host.getReport(reportId);
      els.gmReportDetail.textContent = JSON.stringify(stored, null, 2);
    } catch (error) {
      els.gmReportDetail.textContent = '';
      els.gmReportError.textContent = error && error.message || String(error);
    }
  }

  function safeFilenamePart(value, fallback) {
    var cleaned = String(value || '').trim().replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '');
    return cleaned.slice(0, 60) || fallback;
  }

  function gmReportFilename(stored) {
    stored = stored && typeof stored === 'object' ? stored : {};
    var username = safeFilenamePart(stored.username || stored.userId, 'ukjent');
    var timestamp = new Date(Number(stored.receivedAt) || Date.now()).toISOString()
      .replace(/\.\d{3}Z$/, 'Z')
      .replace(/[:]/g, '-');
    var reportId = safeFilenamePart(stored.id, 'rapport');
    return 'vellum-diagnose-' + username + '-' + timestamp + '-' + reportId + '.json';
  }

  async function exportGmReport(reportId) {
    if (!isGmUser() || !reportId || state.exportingReportId) return;
    state.exportingReportId = reportId;
    els.gmReportError.textContent = '';
    els.gmReportExportStatus.textContent = 'Laster rapporten for eksport ...';
    renderGmReports();
    try {
      var stored = await Host.getReport(reportId);
      if (!stored) throw new Error('Rapporten finnes ikke lenger på TSim');
      var filename = gmReportFilename(stored);
      var result = await Host.saveFile(filename, JSON.stringify(stored, null, 2), {
        recentApp: 'connection-diagnostics',
        title: 'Eksporter diagnoserapport',
        message: 'Velg hvor diagnoserapporten skal lagres.',
        mimeType: 'application/json',
        rawText: true,
        noCompress: true,
        allowDownload: true,
        allowHome: true,
        allowServer: true
      });
      if (!result || result.saved === false) {
        els.gmReportExportStatus.textContent = 'Eksporten ble avbrutt.';
      } else {
        els.gmReportExportStatus.textContent = 'Lagret ' + (result.displayPath || result.path || result.filename || filename);
        addEvent('GM-eksport', 'ok', 'Rapport ' + reportId + ' lagret via VellumOS fil-API', 0);
      }
    } catch (error) {
      els.gmReportExportStatus.textContent = '';
      els.gmReportError.textContent = error && error.message || String(error);
    } finally {
      state.exportingReportId = '';
      renderGmReports();
    }
  }

  function reproducibleEventFilename(recording) {
    var timestamp = new Date(Number(recording && recording.generatedAt) || Date.now()).toISOString()
      .replace(/\.\d{3}Z$/, 'Z')
      .replace(/[:]/g, '-');
    return 'tsim-hendelseslogg-' + timestamp + '.json';
  }

  function canExportServerLog() {
    return !!(state.userInfo && state.userInfo.loginUsername === 'SL' && state.userInfo.isSL);
  }

  async function exportReproducibleEvents() {
    if (!canExportServerLog() || state.exportingRepro) return;
    state.exportingRepro = true;
    render();
    try {
      var response = await root.fetch('/api/debug/reproducible-event-log?minutes=10', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      var recording = await response.json();
      if (!response.ok) throw new Error(recording && recording.error || ('HTTP ' + response.status));
      if (!recording || recording.schema !== 'tsim-reproducible-event-log-v1' || recording.sanitized !== true) {
        throw new Error('Serveren returnerte ikke en sanitert hendelseslogg');
      }
      var filename = reproducibleEventFilename(recording);
      var result = await Host.saveFile(filename, JSON.stringify(recording, null, 2), {
        recentApp: 'connection-diagnostics',
        title: 'Eksporter hendelseslogg',
        message: 'Velg hvor den saniterte hendelsesloggen skal lagres.',
        mimeType: 'application/json',
        rawText: true,
        noCompress: true,
        allowDownload: true,
        allowHome: true,
        allowServer: true
      });
      if (result && result.saved !== false) {
        addEvent('Hendelseslogg', 'ok', String(recording.stats && recording.stats.events || 0) +
          ' hendelser lagret via VellumOS fil-API', 0);
      } else {
        addEvent('Hendelseslogg', 'warn', 'Eksporten ble avbrutt', 0);
      }
    } catch (error) {
      addEvent('Hendelseslogg', 'error', cleanMessage(error && error.message || error), 0);
    } finally {
      state.exportingRepro = false;
      render();
    }
  }

  async function loadReproducibleEventFile() {
    if (!isGmUser()) return;
    var file = els.reproFileInput.files && els.reproFileInput.files[0];
    if (!file) return;
    try {
      var recording = JSON.parse(await file.text());
      if (!root.VellumReproducibleEventPlayer) throw new Error('Avspillingsmodulen er ikke lastet');
      var player = await root.VellumReproducibleEventPlayer.create(recording);
      disposeReproducibleEventPlayer();
      state.reproPlayer = player;
      state.reproFilename = file.name || 'hendelseslogg.json';
      player.setSpeed(els.reproSpeed.value);
      player.onChange = renderReproducibleEventPlayer;
      player.onEnd = function () {
        els.reproStatus.textContent = state.reproFilename + ' - avspilling fullfort';
      };
      if (typeof els.reproDialog.showModal === 'function') els.reproDialog.showModal();
      else els.reproDialog.setAttribute('open', '');
      player.seek(-1);
      addEvent('Hendelseslogg', 'ok', 'Validert og lastet ' + player.events.length + ' hendelser lokalt', 0);
    } catch (error) {
      var message = cleanMessage(error && error.message || error);
      addEvent('Hendelseslogg', 'error', message, 0);
      state.completionStatus = 'error';
      state.completionMessage = 'Kunne ikke åpne hendelsesloggen: ' + message;
      render();
    }
  }

  function renderReproducibleEventPlayer(snapshot) {
    if (!snapshot) return;
    var event = snapshot.event;
    els.reproTimeline.max = String(snapshot.total);
    els.reproTimeline.value = String(snapshot.index + 1);
    els.reproPosition.textContent = String(snapshot.index + 1) + ' / ' + String(snapshot.total);
    els.reproPreviousBtn.disabled = snapshot.index < 0;
    els.reproNextBtn.disabled = snapshot.index >= snapshot.total - 1;
    els.reproPlayBtn.disabled = snapshot.total === 0;
    els.reproPlayBtn.textContent = snapshot.playing ? 'Pause' : 'Spill av';
    els.reproStatus.textContent = state.reproFilename + ' - ' + snapshot.total + ' hendelser';
    els.reproEvent.textContent = event ? JSON.stringify(event, null, 2) : 'Ingen hendelse';
    els.reproState.textContent = JSON.stringify(snapshot.state || {}, null, 2);
  }

  function closeReproducibleEventPlayer() {
    if (state.reproPlayer) state.reproPlayer.pause();
    if (typeof els.reproDialog.close === 'function') els.reproDialog.close();
    else els.reproDialog.removeAttribute('open');
  }

  function disposeReproducibleEventPlayer() {
    if (state.reproPlayer && typeof state.reproPlayer.dispose === 'function') state.reproPlayer.dispose();
    state.reproPlayer = null;
    state.reproFilename = '';
  }

  function dateTimeText(timestamp) {
    try { return new Date(timestamp || Date.now()).toLocaleString('nb-NO'); }
    catch (_) { return ''; }
  }

  function readPendingReports() {
    try {
      var parsed = JSON.parse(root.localStorage.getItem(PENDING_REPORTS_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) { return []; }
  }

  function writePendingReports(reports) {
    try { root.localStorage.setItem(PENDING_REPORTS_KEY, JSON.stringify((reports || []).slice(-5))); }
    catch (_) { /* storage may be blocked */ }
  }

  function queuePendingReport(report) {
    var reports = readPendingReports().filter(function (item) { return item && item.runId !== report.runId; });
    reports.push(report);
    writePendingReports(reports);
  }

  function removePendingReport(runId) {
    writePendingReports(readPendingReports().filter(function (item) { return item && item.runId !== runId; }));
  }

  async function retryPendingReports() {
    if (!Host || state.retryingPendingReports) return;
    var reports = readPendingReports();
    if (!reports.length) return;
    state.retryingPendingReports = true;
    var remaining = [];
    try {
      for (var i = 0; i < reports.length; i += 1) {
        try {
          var submitted = await submitReport(reports[i]);
          var result = submitted.result;
          if (reports[i] && reports[i].runId === state.runId) {
            state.reportId = result.reportId || '';
            state.reportStatus = 'sent';
            state.reportMessage = (state.reportId ? 'Rapport sendt til GM: ' + state.reportId : 'Rapport sendt til GM') +
              ' (' + (submitted.transport.encoding === 'br+base64' ? 'Brotli' : 'JSON') + ')';
            addEvent('Rapport', 'ok', state.reportId || 'Mottatt av server', 0);
          }
        }
        catch (_) { remaining.push(reports[i]); }
      }
    } finally {
      state.retryingPendingReports = false;
    }
    writePendingReports(remaining);
    if (remaining.length) {
      state.reportRetryAttempts += 1;
      schedulePendingReportRetry();
    } else {
      state.reportRetryAttempts = 0;
      stopReportRetryTimer();
    }
    render();
  }

  function schedulePendingReportRetry() {
    if (state.reportRetryTimer || !readPendingReports().length) return;
    var delayMs = Math.min(60000, 5000 * Math.pow(2, Math.min(4, state.reportRetryAttempts)));
    state.reportRetryTimer = root.setTimeout(function () {
      state.reportRetryTimer = null;
      retryPendingReports();
    }, delayMs);
  }

  function stopReportRetryTimer() {
    if (state.reportRetryTimer) root.clearTimeout(state.reportRetryTimer);
    state.reportRetryTimer = null;
  }

  function downloadReport() {
    var report = state.lastReport || buildReport();
    var blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = (state.reportId || report.runId || 'vellum-diagnose') + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    root.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function setStatus(key, status, detail) {
    var item = document.querySelector('[data-status-key="' + key + '"]');
    if (!item) return;
    var dot = item.querySelector('.status-dot');
    var text = item.querySelector('p');
    dot.className = 'status-dot ' + (status || 'unknown');
    text.textContent = cleanMessage(detail) || 'Ukjent';
    text.title = text.textContent;
  }

  function render() {
    els.runState.textContent = state.running
      ? (state.mode === 'soak'
        ? 'Langtidsprøve kjører'
        : (state.mode === 'roger-receive'
          ? 'Mottakstesten kjører'
          : (state.mode === INCIDENT_CAPTURE_MODE ? 'D6 !-fangst kjører' : 'Test kjører')))
      : (state.finishedAt ? 'Fullført' : 'Klar');
    els.runState.className = 'run-state ' + (state.running ? 'running' : 'idle');
    els.startIncidentBtn.disabled = state.running;
    els.startIncidentBtn.hidden = state.running;
    els.startIncidentBtn.textContent = state.finishedAt ? 'Test ! i D6 igjen' : 'Test ! i D6';
    els.startReceiveBtn.disabled = state.running;
    els.startReceiveBtn.hidden = state.running;
    els.startReceiveBtn.textContent = state.finishedAt ? 'Belastningstest igjen' : 'Belastningstest';
    els.stopBtn.disabled = !state.running;
    els.stopBtn.hidden = !state.running;
    els.stopAlarmBtn.disabled = !state.completionAlarmActive;
    els.stopAlarmBtn.hidden = !state.completionAlarmActive;
    els.durationSelect.disabled = state.running;
    els.intervalSelect.disabled = state.running;
    els.includeRolls.disabled = state.running;
    els.completionSummary.textContent = state.completionMessage + completionReportSuffix();
    els.completionSummary.className = 'completion-summary ' + (state.completionStatus || 'idle');
    els.submitBtn.disabled = state.running || !state.lastReport || state.sendingReport;
    els.submitBtn.textContent = state.sendingReport
      ? 'Sender ...'
      : (state.reportStatus === 'sent' ? 'Send på nytt' : (state.reportStatus === 'error' ? 'Prøv igjen' : 'Send rapport'));
    els.downloadBtn.disabled = state.running || !state.lastReport;
    els.exportReproBtn.disabled = state.running || state.exportingRepro;
    els.exportReproBtn.textContent = state.exportingRepro ? 'Eksporterer ...' : 'Eksporter hendelser';
    els.reportId.textContent = state.reportMessage || state.reportId || (readPendingReports().length ? 'Rapport venter lokalt' : 'Ingen rapport');
    els.reportId.className = 'report-id ' + (state.reportStatus || 'idle');
    els.reportId.title = els.reportId.textContent;
    els.sampleCount.textContent = state.samples.length + (state.samples.length === 1 ? ' måling' : ' målinger');
    renderMetrics();
    renderClientMatrix();
    renderEvents();
  }

  function renderMetrics() {
    var sample = state.samples.length ? state.samples[state.samples.length - 1] : null;
    var values = sample ? [
      sample.pingOk ? sample.pingMs + ' ms' : 'Feil',
      String(sample.reconnectAttempts),
      sample.sharedIp ? String(sample.sharedIp.activeConnections) : '–',
      sample.sharedIp ? String(sample.sharedIp.throttleTier || 'normal') : '–',
      sample.rollHttp ? String(sample.rollHttp.active || 0) : '–',
      sample.rollHttp ? String(sample.rollHttp.p95DurationMs || 0) + ' ms' : '–',
      sample.connectionState
        ? String(sample.connectionState.gmUsers || 0) + ' + ' + String(sample.connectionState.nonGmUsers || 0)
        : String(sample.serverConnections || 0),
      String(sample.diceQueue || 0),
      sample.clientPerformance ? String(Math.round(sample.clientPerformance.cpuPercent || 0)) + '%' : '-',
      sample.clientPerformance ? String(Math.round(sample.clientPerformance.eventLoopLagMs || 0)) + ' ms' : '-'
    ] : ['–', '–', '–', '–', '–', '–', '–', '–'];
    var nodes = els.metrics.querySelectorAll('dd');
    for (var i = 0; i < nodes.length; i += 1) nodes[i].textContent = values[i] || '–';
  }

  function renderEvents() {
    if (!state.events.length) {
      els.eventRows.innerHTML = '<tr class="empty-row"><td colspan="5">Ingen hendelser</td></tr>';
      return;
    }
    els.eventRows.innerHTML = state.events.slice().reverse().map(function (item) {
      return '<tr class="level-' + escapeHtml(item.level) + '">' +
        '<td>' + escapeHtml(nowText(item.at)) + '</td>' +
        '<td title="' + escapeHtml(item.stage) + '">' + escapeHtml(item.stage) + '</td>' +
        '<td>' + escapeHtml(statusLabel(item.level)) + '</td>' +
        '<td title="' + escapeHtml(item.detail) + '">' + escapeHtml(item.detail) + '</td>' +
        '<td>' + escapeHtml(item.durationMs || '') + '</td></tr>';
    }).join('');
  }

  function statusLabel(level) {
    return { ok: 'OK', warn: 'Varsel', error: 'Feil', pending: 'Tester' }[level] || level || '';
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  root.ConnectionDiagnosticsTestHooks = {
    buildReport: buildReport,
    prepareReportSubmission: prepareReportSubmission,
    recordSnapshot: recordSnapshot,
    startIncidentCaptureTest: startIncidentCaptureTest,
    startRogerReceiveTest: startRogerReceiveTest,
    startQuickTest: startQuickTest,
    startSoakTest: startSoakTest,
    runProductionSkokkReceiveTest: runProductionSkokkReceiveTest,
    runProductionD6ReceiveTest: runProductionD6ReceiveTest,
    playCompletionPing: playCompletionPing,
    attachClientMatrixRates: attachClientMatrixRates,
    renderClientMatrix: renderClientMatrix,
    updateClientMatrixAvailability: updateClientMatrixAvailability,
    getState: function () { return state; }
  };

  document.addEventListener('DOMContentLoaded', init);
})(window);
