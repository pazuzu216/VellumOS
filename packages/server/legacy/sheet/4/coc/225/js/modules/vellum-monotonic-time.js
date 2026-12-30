/* Shared monotonic clock for VellumOS and hosted apps. */
(function (root) {
  'use strict';

  var SCHEMA = 'tsim-monotonic-time-v1';
  var HOST_SAMPLE_INTERVAL_MS = 30000;

  function finite(value, fallback) {
    var parsed = Number(value);
    return isFinite(parsed) ? parsed : fallback;
  }

  function createTimebase(options) {
    var opts = options || {};
    var wallNow = typeof opts.wallNow === 'function' ? opts.wallNow : function () { return Date.now(); };
    var rawMonotonicNow = typeof opts.monotonicNow === 'function'
      ? opts.monotonicNow
      : function () {
          return root.performance && typeof root.performance.now === 'function'
            ? root.performance.now()
            : wallNow();
        };
    var anchorWall = finite(wallNow(), Date.now());
    var anchorMono = finite(rawMonotonicNow(), 0);
    var lastMono = anchorMono;
    var lastLocal = anchorWall;
    var lastServer = anchorWall;
    var serverOffsetMs = 0;
    var serverBootId = '';
    var serverSequence = 0;
    var samples = [];
    var synced = false;

    function monotonicNow() {
      lastMono = Math.max(lastMono, finite(rawMonotonicNow(), lastMono));
      return lastMono;
    }

    function localAtMono(monoValue) {
      return anchorWall + Math.max(0, finite(monoValue, lastMono) - anchorMono);
    }

    function localNow() {
      lastLocal = Math.max(lastLocal, localAtMono(monotonicNow()));
      return lastLocal;
    }

    function normalizeClock(value) {
      var source = value && value.serverClock ? value.serverClock : value;
      if (!source || typeof source !== 'object') return null;
      var timeMs = finite(source.timeMs, 0);
      if (!timeMs) return null;
      return {
        schema: String(source.schema || SCHEMA),
        bootId: String(source.bootId || ''),
        sequence: Math.max(0, Math.floor(finite(source.sequence, 0))),
        timeMs: timeMs,
        elapsedMs: Math.max(0, finite(source.elapsedMs, 0)),
        wallTimeMs: finite(source.wallTimeMs, timeMs),
        wallAdjustmentMs: finite(source.wallAdjustmentMs, 0)
      };
    }

    function selectOffset() {
      if (!samples.length) return serverOffsetMs;
      var sorted = samples.slice().sort(function (left, right) {
        return left.rttMs - right.rttMs || left.observedMono - right.observedMono;
      });
      return sorted[0].offsetMs;
    }

    function observeServerClock(value, transport) {
      var clock = normalizeClock(value);
      if (!clock) return false;
      var details = transport || {};
      var receivedMono = finite(details.receivedMonoMs, monotonicNow());
      var sentMono = finite(details.sentMonoMs, 0);
      var serverReceive = finite(details.serverReceiveTimeMs, 0);
      var serverSend = finite(details.serverSendTimeMs, clock.timeMs);
      var offset;
      var rttMs;

      if (serverBootId && clock.bootId && serverBootId !== clock.bootId) {
        samples = [];
        synced = false;
        serverSequence = 0;
      }
      var hadSynchronizedSample = synced;
      if (clock.bootId) serverBootId = clock.bootId;
      serverSequence = Math.max(serverSequence, clock.sequence);

      if (sentMono > 0 && receivedMono >= sentMono && serverReceive > 0 && serverSend >= serverReceive) {
        var processingMs = Math.max(0, serverSend - serverReceive);
        rttMs = Math.max(0, (receivedMono - sentMono) - processingMs);
        offset = ((serverReceive + serverSend) / 2) - localAtMono((sentMono + receivedMono) / 2);
      } else {
        rttMs = Number.MAX_SAFE_INTEGER;
        offset = clock.timeMs - localAtMono(receivedMono);
      }
      if (!isFinite(offset)) return false;

      samples.push({
        offsetMs: offset,
        rttMs: rttMs,
        observedMono: receivedMono
      });
      if (samples.length > 12) samples.shift();
      serverOffsetMs = selectOffset();
      synced = true;
      var synchronizedNow = Math.max(localNow() + serverOffsetMs, clock.timeMs);
      lastServer = hadSynchronizedSample
        ? Math.max(lastServer, synchronizedNow)
        : synchronizedNow;
      return true;
    }

    function observeServerMessage(message, receivedMonoMs) {
      if (!message || typeof message !== 'object') return false;
      return observeServerClock(message.serverClock || message.clock, {
        sentMonoMs: finite(message.clientMonoMs, finite(message.echoClientMonoMs, 0)),
        receivedMonoMs: finite(receivedMonoMs, monotonicNow()),
        serverReceiveTimeMs: finite(message.serverReceiveTimeMs, 0),
        serverSendTimeMs: finite(message.serverSendTimeMs, 0)
      });
    }

    function serverNow() {
      var candidate = synced ? localNow() + serverOffsetMs : localNow();
      lastServer = Math.max(lastServer, candidate);
      return lastServer;
    }

    function serverSnapshot() {
      return {
        schema: SCHEMA,
        bootId: serverBootId,
        sequence: serverSequence,
        timeMs: serverNow(),
        elapsedMs: 0,
        wallTimeMs: finite(wallNow(), localNow()),
        wallAdjustmentMs: finite(wallNow(), localNow()) - serverNow(),
        synced: synced,
        quality: !synced ? 'local' : (samples.some(function (sample) {
          return sample.rttMs < Number.MAX_SAFE_INTEGER;
        }) ? 'synced' : 'coarse')
      };
    }

    function compareOrder(leftValue, rightValue) {
      var left = normalizeClock(leftValue);
      var right = normalizeClock(rightValue);
      if (!left && !right) return 0;
      if (!left) return -1;
      if (!right) return 1;
      if (left.bootId && right.bootId && left.bootId === right.bootId && left.sequence && right.sequence) {
        return left.sequence - right.sequence;
      }
      if (left.timeMs !== right.timeMs) return left.timeMs - right.timeMs;
      return left.sequence - right.sequence;
    }

    function resetSamples() {
      samples = [];
      synced = false;
      serverOffsetMs = 0;
    }

    return {
      schema: SCHEMA,
      monotonicNow: monotonicNow,
      localNow: localNow,
      serverNow: serverNow,
      serverSnapshot: serverSnapshot,
      observeServerClock: observeServerClock,
      observeServerMessage: observeServerMessage,
      compareOrder: compareOrder,
      resetSamples: resetSamples
    };
  }

  var api = createTimebase();
  var hostRequestSequence = 0;
  var pendingHostSamples = {};

  function hostWindow() {
    if (root.parent && root.parent !== root) return root.parent;
    if (root.opener && !root.opener.closed) return root.opener;
    return null;
  }

  function requestHostSample() {
    var target = hostWindow();
    if (!target || typeof target.postMessage !== 'function') return false;
    var requestId = 'time-' + (++hostRequestSequence).toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    var sentMono = api.monotonicNow();
    pendingHostSamples[requestId] = sentMono;
    try {
      target.postMessage({
        type: 'coc-app-time-sample',
        requestId: requestId,
        clientMonoMs: sentMono
      }, '*');
      return true;
    } catch (_error) {
      delete pendingHostSamples[requestId];
      return false;
    }
  }

  function handleHostMessage(event) {
    var data = event && event.data;
    if (!data) return;
    if (data.type === 'coc-app-time-sample') {
      var hostReceiveTimeMs = api.serverNow();
      var serverClock = api.serverSnapshot();
      var hostSendTimeMs = api.serverNow();
      serverClock.timeMs = hostSendTimeMs;
      try {
        if (event.source && event.source !== root) {
          event.source.postMessage({
            type: 'coc-host-time-sample',
            serverClock: serverClock,
            hostReceiveTimeMs: hostReceiveTimeMs,
            hostSendTimeMs: hostSendTimeMs,
            echoClientMonoMs: finite(data.clientMonoMs, 0),
            requestId: data.requestId || null
          }, '*');
        }
      } catch (_error) {}
      return;
    }
    if (data.type !== 'coc-host-time-sample') return;
    var requestId = String(data.requestId || '');
    var sentMono = finite(pendingHostSamples[requestId], finite(data.echoClientMonoMs, 0));
    delete pendingHostSamples[requestId];
    api.observeServerClock(data.serverClock || data.clock, {
      sentMonoMs: sentMono,
      receivedMonoMs: api.monotonicNow(),
      serverReceiveTimeMs: finite(data.hostReceiveTimeMs, 0),
      serverSendTimeMs: finite(data.hostSendTimeMs, 0)
    });
  }

  function requestFreshSample() {
    api.resetSamples();
    requestHostSample();
  }

  api.requestHostSample = requestHostSample;
  api.markResumed = requestFreshSample;
  api._createForTests = createTimebase;

  if (typeof root.addEventListener === 'function') {
    root.addEventListener('message', handleHostMessage);
    root.addEventListener('pageshow', requestFreshSample);
    root.addEventListener('vellum-app-resume', requestFreshSample);
    root.addEventListener('vellum-resume-complete', requestFreshSample);
  }
  if (root.document && typeof root.document.addEventListener === 'function') {
    root.document.addEventListener('visibilitychange', function () {
      if (root.document.visibilityState === 'visible') requestHostSample();
    });
  }
  if (hostWindow()) {
    requestHostSample();
    if (typeof root.setInterval === 'function') {
      root.setInterval(requestHostSample, HOST_SAMPLE_INTERVAL_MS);
    }
  }

  root.VellumMonotonicTime = api;
})(typeof window !== 'undefined' ? window : globalThis);
