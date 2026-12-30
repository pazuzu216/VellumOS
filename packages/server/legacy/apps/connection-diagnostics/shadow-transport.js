(function (root) {
  'use strict';

  var activeSockets = new Set();
  var requestSequence = 100000;

  function delay(ms) {
    return new Promise(function (resolve) { root.setTimeout(resolve, Math.max(0, ms || 0)); });
  }

  function waitForPromise(promise, timeoutMs) {
    if (!promise || typeof promise.then !== 'function') {
      return Promise.resolve({ waited: false, timedOut: false, value: null });
    }
    return new Promise(function (resolve) {
      var settled = false;
      var timer = root.setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve({ waited: true, timedOut: true, value: null });
      }, Math.max(1000, Number(timeoutMs) || 240000));
      Promise.resolve(promise).then(function (value) {
        if (settled) return;
        settled = true;
        root.clearTimeout(timer);
        resolve({ waited: true, timedOut: false, value: value || null });
      }, function (error) {
        if (settled) return;
        settled = true;
        root.clearTimeout(timer);
        resolve({
          waited: true,
          timedOut: false,
          value: { failed: true, error: clean(error && error.message || error, 160) }
        });
      });
    });
  }

  function clean(value, limit) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, limit || 200);
  }

  function websocketUrl() {
    return (root.location.protocol === 'https:' ? 'wss://' : 'ws://') + root.location.host + '/';
  }

  function compactStatus(status) {
    status = status && typeof status === 'object' ? status : {};
    var server = status.server || {};
    var runtime = status.runtime || {};
    return {
      error: clean(status.error, 200),
      diagnosticSchemaVersion: Number(status.diagnosticSchemaVersion || 0),
      serverTime: Number(status.serverTime || 0),
      capabilities: Array.isArray(status.capabilities) ? status.capabilities.slice(0, 20) : [],
      connection: status.connection || null,
      sharedIp: status.sharedIp || null,
      runtime: {
        startedAt: Number(runtime.startedAt || 0),
        uptimeMs: Number(runtime.uptimeMs || 0),
        cpuPercent: Number(runtime.cpuPercent || 0),
        memory: runtime.memory || null,
        eventLoopLag: runtime.eventLoopLag || null
      },
      server: {
        connections: Number(server.connections || 0),
        users: Number(server.users || 0),
        connectionState: server.connectionState || null,
        rollHttp: server.rollHttp || null,
        rollCorrelation: server.rollCorrelation || null,
        queueDelivery: server.queueDelivery || null,
        wsCounters: server.wsCounters || null,
        diagnosticScenario: server.diagnosticScenario || null,
        productionTimeline: server.productionTimeline ? {
          schema: server.productionTimeline.schema || '',
          bootId: server.productionTimeline.bootId || '',
          dropped: Number(server.productionTimeline.dropped || 0),
          events: (Array.isArray(server.productionTimeline.events) ? server.productionTimeline.events : []).slice(-100)
        } : null,
        internalFileHttp: server.internalFileHttp ? {
          active: Number(server.internalFileHttp.active || 0),
          queued: Number(server.internalFileHttp.queued || 0),
          rejected: Number(server.internalFileHttp.rejected || 0),
          pressure: !!server.internalFileHttp.pressure,
          oldestQueuedMs: Number(server.internalFileHttp.oldestQueuedMs || 0),
          metrics: server.internalFileHttp.metrics || null,
          byUser: server.internalFileHttp.byUser || null,
          byOrigin: server.internalFileHttp.byOrigin || null,
          byCommand: server.internalFileHttp.byCommand || null,
          errors: server.internalFileHttp.errors || null,
          mkdir: server.internalFileHttp.mkdir || null
        } : null
      }
    };
  }

  function compactScenarioResponse(response) {
    response = response && typeof response === 'object' ? response : {};
    var scenario = response.scenario && typeof response.scenario === 'object' ? response.scenario : {};
    return {
      success: response.success !== false && !response.error,
      error: clean(response.error, 160),
      active: !!scenario.active,
      supported: scenario.supported !== false,
      runId: clean(scenario.runId, 40),
      startedAt: Number(scenario.startedAt || 0),
      expiresAt: Number(scenario.expiresAt || 0),
      stoppedAt: Number(scenario.stoppedAt || 0),
      stopReason: clean(scenario.stopReason, 80),
      remainingMs: Number(scenario.remainingMs || 0),
      actorUsers: Number(scenario.actorUsers || 0),
      actorSockets: Number(scenario.actorSockets || 0),
      roles: scenario.roles || null,
      metrics: scenario.metrics || null,
      recentRolls: Array.isArray(scenario.recentRolls) ? scenario.recentRolls.slice(-20) : []
    };
  }

  function sendJson(state, message) {
    if (!state.ws || state.ws.readyState !== root.WebSocket.OPEN) return false;
    try {
      state.ws.send(JSON.stringify(message));
      return true;
    } catch (error) {
      state.errors.push(clean(error && error.message || error));
      return false;
    }
  }

  function request(state, type, payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var requestId = ++requestSequence;
      var timer = root.setTimeout(function () {
        state.pending.delete(requestId);
        reject(new Error(type + ' timed out'));
      }, Math.max(500, Number(timeoutMs) || 7000));
      state.pending.set(requestId, { resolve: resolve, reject: reject, timer: timer, type: type });
      if (!sendJson(state, Object.assign({ type: type, requestId: requestId }, payload || {}))) {
        root.clearTimeout(timer);
        state.pending.delete(requestId);
        reject(new Error(type + ' could not be sent'));
      }
    });
  }

  function settlePending(state, message) {
    var pending = message && state.pending.get(message.requestId);
    if (!pending) return false;
    state.pending.delete(message.requestId);
    root.clearTimeout(pending.timer);
    if (message.type === 'ERROR' || message.error) {
      pending.reject(new Error(message.error || message.code || message.message || pending.type + ' failed'));
    } else {
      pending.resolve(message);
    }
    return true;
  }

  function percentile(values, fraction) {
    if (!values.length) return 0;
    var sorted = values.slice().sort(function (left, right) { return left - right; });
    var index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1));
    return Math.round(sorted[index]);
  }

  function directionalKey(runId, lane, sequence) {
    return String(runId || '') + ':' + Number(lane || 0) + ':' + Number(sequence || 0);
  }

  function makeDirectionalPayload(runId, lane, sequence, size) {
    var seed = String(runId || '') + ':' + lane + ':' + sequence + '|';
    var pattern = seed + 'a7Q2m9X4k1P8v3N6';
    return pattern.repeat(Math.ceil(size / pattern.length)).slice(0, size);
  }

  async function runDirectionalProbe(states, options) {
    states = Array.isArray(states) ? states.filter(Boolean) : [];
    var primaryState = states[0] || { capabilities: [] };
    var supported = primaryState.capabilities.indexOf('diagnostic-directional-probe-v1') >= 0;
    var configuredDurationMs = Number(options.directionalDurationMs) || Math.max(
      Number(options.backgroundDurationMs) || 0,
      Number(options.mapLoadDurationMs) || 0
    ) || 30000;
    var durationMs = Math.max(1000, Math.min(60000, configuredDurationMs));
    var intervalMs = Math.max(200, Math.min(2000, Number(options.directionalIntervalMs) || 500));
    var timeoutMs = Math.max(500, Math.min(15000, Number(options.directionalTimeoutMs) || 7000));
    var stallThresholdMs = Math.max(500, Math.min(timeoutMs, Number(options.directionalStallThresholdMs) || 1500));
    var result = {
      supported: supported,
      requestedDurationMs: durationMs,
      durationMs: 0,
      intervalMs: intervalMs,
      timeoutMs: timeoutMs,
      stallThresholdMs: stallThresholdMs,
      connectionsUsed: states.length,
      sent: 0,
      received: 0,
      receivedLate: 0,
      failed: 0,
      skippedForBacklog: 0,
      witnessed: 0,
      oneWayStalls: 0,
      hardOneWayStalls: 0,
      maxWitnessLeadMs: 0,
      classification: supported ? 'healthy' : 'unsupported',
      unsupportedReason: supported ? '' : 'diagnostic-directional-probe-v1 missing',
      perLane: [],
      suspectEvents: [],
      errors: [],
      success: false
    };
    if (!supported || states.length < 2) {
      if (supported && states.length < 2) {
        result.unsupportedReason = 'at least two diagnostic sockets are required';
        result.classification = 'unsupported';
      }
      return result;
    }

    var runId = clean(options.runId || Date.now().toString(36), 40).toUpperCase();
    var payloadSizes = [64, 128, 256, 512];
    var responseSizes = [128, 256, 512, 1024];
    var startedAt = Date.now();
    var endAt = startedAt + durationMs;
    var nextAt = startedAt;
    var sequences = states.map(function () { return 0; });
    var laneInFlight = states.map(function () { return 0; });
    var inFlight = new Set();
    var records = [];

    function dispatch(state, lane) {
      sequences[lane] += 1;
      var sequence = sequences[lane];
      var sizeIndex = (sequence + lane) % payloadSizes.length;
      var sentAt = Date.now();
      var record = {
        key: directionalKey(runId, lane, sequence),
        lane: lane,
        sequence: sequence,
        sentAt: sentAt,
        timeoutAt: sentAt + timeoutMs,
        requestCompletedAt: 0,
        requestFailedAt: 0,
        error: ''
      };
      records.push(record);
      result.sent += 1;
      laneInFlight[lane] += 1;
      var currentPromise = request(state, 'DIAGNOSTIC_DIRECTIONAL_PROBE', {
        runId: runId,
        lane: lane,
        sequence: sequence,
        payload: makeDirectionalPayload(runId, lane, sequence, payloadSizes[sizeIndex]),
        responseBytes: responseSizes[sizeIndex]
      }, timeoutMs).then(function () {
        record.requestCompletedAt = Date.now();
      }).catch(function (error) {
        record.requestFailedAt = Date.now();
        record.error = clean(error && error.message || error);
        if (result.errors.length < 12) result.errors.push(record.error);
      });
      inFlight.add(currentPromise);
      currentPromise.finally(function () {
        laneInFlight[lane] = Math.max(0, laneInFlight[lane] - 1);
        inFlight.delete(currentPromise);
      });
    }

    while (true) {
      var now = Date.now();
      while (now >= nextAt && nextAt < endAt) {
        states.forEach(function (state, lane) {
          if (laneInFlight[lane] >= 20) {
            result.skippedForBacklog += 1;
            return;
          }
          dispatch(state, lane);
        });
        nextAt += intervalMs;
      }
      if (now >= endAt) break;
      await delay(Math.min(50, Math.max(1, endAt - Date.now())));
    }
    await Promise.allSettled(Array.from(inFlight));
    await delay(100);
    var finishedAt = Date.now();

    function earliestWitness(record) {
      var events = states.map(function (state, observerLane) {
        if (observerLane === record.lane) return null;
        return state.directionalWitnesses.get(record.key) || null;
      }).filter(Boolean).sort(function (left, right) { return left.at - right.at; });
      return events[0] || null;
    }

    var laneRecords = states.map(function () { return []; });
    records.forEach(function (record) {
      laneRecords[record.lane].push(record);
      var echo = states[record.lane].directionalEchoes.get(record.key) || null;
      var witness = earliestWitness(record);
      var echoAt = Number(echo && echo.at || 0);
      var witnessAt = Number(witness && witness.at || 0);
      var witnessLeadMs = witnessAt ? Math.max(0, (echoAt || finishedAt) - witnessAt) : 0;
      var witnessedBeforeTimeout = !!(witnessAt && witnessAt <= record.timeoutAt);
      var sourceSendAccepted = !witness || witness.sourceSendAccepted !== false;
      var oneWayStall = witnessedBeforeTimeout && sourceSendAccepted && witnessLeadMs >= stallThresholdMs;
      var hardOneWayStall = oneWayStall && !echoAt;

      if (echoAt) {
        result.received += 1;
        if (echoAt > record.timeoutAt) result.receivedLate += 1;
      } else {
        result.failed += 1;
      }
      if (witness) result.witnessed += 1;
      if (oneWayStall) result.oneWayStalls += 1;
      if (hardOneWayStall) result.hardOneWayStalls += 1;
      result.maxWitnessLeadMs = Math.max(result.maxWitnessLeadMs, witnessLeadMs);

      record.echoAt = echoAt;
      record.witnessAt = witnessAt;
      record.witnessLeadMs = witnessLeadMs;
      record.oneWayStall = oneWayStall;
      record.hardOneWayStall = hardOneWayStall;
      if (oneWayStall && result.suspectEvents.length < 24) {
        result.suspectEvents.push({
          lane: record.lane,
          sequence: record.sequence,
          sentAt: record.sentAt,
          witnessAt: witnessAt,
          echoAt: echoAt,
          witnessLeadMs: witnessLeadMs,
          hard: hardOneWayStall,
          sourceSendAccepted: sourceSendAccepted,
          sourceBufferedBefore: Number(witness && witness.sourceBufferedBefore || 0),
          sourceBufferedAfter: Number(witness && witness.sourceBufferedAfter || 0),
          socketReadyState: Number(states[record.lane].ws && states[record.lane].ws.readyState)
        });
      }
    });

    result.perLane = laneRecords.map(function (items, lane) {
      var echoes = items.filter(function (item) { return item.echoAt; });
      var latencies = echoes.map(function (item) { return item.echoAt - item.sentAt; });
      var longestGap = 0;
      var previousEchoAt = 0;
      echoes.sort(function (left, right) { return left.echoAt - right.echoAt; }).forEach(function (item) {
        if (previousEchoAt) longestGap = Math.max(longestGap, item.echoAt - previousEchoAt);
        previousEchoAt = item.echoAt;
      });
      var consecutive = 0;
      var maxConsecutive = 0;
      items.sort(function (left, right) { return left.sequence - right.sequence; }).forEach(function (item) {
        consecutive = item.oneWayStall ? consecutive + 1 : 0;
        maxConsecutive = Math.max(maxConsecutive, consecutive);
      });
      return {
        lane: lane,
        sent: items.length,
        received: echoes.length,
        failed: items.length - echoes.length,
        witnessed: items.filter(function (item) { return item.witnessAt; }).length,
        oneWayStalls: items.filter(function (item) { return item.oneWayStall; }).length,
        hardOneWayStalls: items.filter(function (item) { return item.hardOneWayStall; }).length,
        maxConsecutiveOneWayStalls: maxConsecutive,
        latencyMs: {
          p50: percentile(latencies, 0.5),
          p95: percentile(latencies, 0.95),
          max: latencies.length ? Math.max.apply(null, latencies) : 0
        },
        longestReceiveGapMs: longestGap,
        socketOpenAtEnd: !!(states[lane].ws && states[lane].ws.readyState === root.WebSocket.OPEN),
        closeCount: states[lane].closes.length
      };
    });

    result.durationMs = Math.max(1, finishedAt - startedAt);
    if (result.oneWayStalls > 0) result.classification = 'one-way-server-to-client-stall';
    else if (result.failed > 0 || result.receivedLate > 0) result.classification = 'probe-timeout-without-one-way-proof';
    else if (result.witnessed < result.sent) result.classification = 'incomplete-witness-coverage';
    result.success = result.classification === 'healthy' && result.received === result.sent;
    return result;
  }

  async function runBackgroundTraffic(states, options) {
    states = Array.isArray(states) ? states.filter(Boolean) : [];
    var primaryState = states[0] || { capabilities: [] };
    var supported = primaryState.capabilities.indexOf('diagnostic-echo-v1') >= 0;
    var asymmetricSupported = primaryState.capabilities.indexOf('diagnostic-asymmetric-load-v1') >= 0;
    var targetUploadBytesPerSecond = Math.max(0, Math.min(1024 * 1024,
      Number(options.backgroundUploadBytesPerSecond || options.backgroundBytesPerSecond) || 250000));
    var targetDownloadBytesPerSecond = Math.max(targetUploadBytesPerSecond, Math.min(5 * 1024 * 1024,
      Number(options.backgroundDownloadBytesPerSecond) || 1250000));
    var durationMs = Math.max(1000, Math.min(60000, Number(options.backgroundDurationMs) || 30000));
    var payloadBytes = Math.max(2048, Math.min(12 * 1024, Number(options.backgroundChunkBytes) || 4 * 1024));
    var responseRatio = targetUploadBytesPerSecond > 0
      ? targetDownloadBytesPerSecond / targetUploadBytesPerSecond
      : 1;
    var requestedResponsePayloadBytes = Math.max(payloadBytes, Math.min(60 * 1024,
      Math.round(payloadBytes * responseRatio)));
    var result = {
      supported: supported,
      asymmetricSupported: asymmetricSupported,
      targetUploadBytesPerSecond: targetUploadBytesPerSecond,
      targetDownloadBytesPerSecond: targetDownloadBytesPerSecond,
      targetUploadMbitPerSecond: Math.round((targetUploadBytesPerSecond * 8 / 1000000) * 100) / 100,
      targetDownloadMbitPerSecond: Math.round((targetDownloadBytesPerSecond * 8 / 1000000) * 100) / 100,
      targetMbitPerSecond: Math.round((targetUploadBytesPerSecond * 8 / 1000000) * 100) / 100,
      requestedDurationMs: durationMs,
      durationMs: 0,
      payloadBytes: payloadBytes,
      requestedResponsePayloadBytes: requestedResponsePayloadBytes,
      connectionsUsed: states.length,
      targetMessagesPerSecond: targetUploadBytesPerSecond > 0
        ? Math.round((targetUploadBytesPerSecond / payloadBytes) * 10) / 10
        : 0,
      sent: 0,
      received: 0,
      failed: 0,
      responseSizeMismatch: 0,
      delayedOver3s: 0,
      skippedForBacklog: 0,
      skippedForSchedulerLag: 0,
      bytesUp: 0,
      bytesDown: 0,
      measuredUpMbitPerSecond: 0,
      measuredDownMbitPerSecond: 0,
      achievedUploadRatio: 0,
      achievedDownloadRatio: 0,
      latencyMs: { p50: 0, p95: 0, max: 0 },
      maxInFlight: 0,
      unsupportedReason: '',
      errors: [],
      success: false
    };
    if (!supported) {
      result.unsupportedReason = 'diagnostic-echo-v1 missing';
      return result;
    }
    if (!asymmetricSupported) {
      result.unsupportedReason = 'diagnostic-asymmetric-load-v1 missing';
      return result;
    }
    if (targetUploadBytesPerSecond <= 0) return result;

    var payload = Array(payloadBytes + 1).join('v');
    var intervalMs = Math.max(20, Math.round((payloadBytes / targetUploadBytesPerSecond) * 1000));
    var startedAt = Date.now();
    var endAt = startedAt + durationMs;
    var sequence = 0;
    var inFlight = new Set();
    var latencies = [];
    var tokenBudget = 1;
    var lastBudgetAt = startedAt;

    function dispatchEcho(currentSequence) {
      var requestStartedAt = Date.now();
      var trafficState = states[currentSequence % states.length];
      var currentPromise = request(trafficState, 'DIAGNOSTIC_ECHO', {
        sequence: currentSequence,
        payload: payload,
        responseBytes: requestedResponsePayloadBytes
      }, 15000)
        .then(function (message) {
          var receivedBytes = typeof message.payload === 'string' ? message.payload.length : 0;
          var expectedBytes = asymmetricSupported ? requestedResponsePayloadBytes : payloadBytes;
          result.received += 1;
          result.bytesDown += receivedBytes;
          if (receivedBytes !== expectedBytes) result.responseSizeMismatch += 1;
          var latencyMs = Math.max(0, Date.now() - requestStartedAt);
          if (latencyMs >= 3000) result.delayedOver3s += 1;
          latencies.push(latencyMs);
        })
        .catch(function (error) {
          result.failed += 1;
          if (result.errors.length < 12) result.errors.push(clean(error && error.message || error));
        });
      currentPromise.finally(function () { inFlight.delete(currentPromise); });
      return currentPromise;
    }

    while (Date.now() < endAt) {
      var budgetAt = Date.now();
      var elapsedBudgetMs = Math.max(0, budgetAt - lastBudgetAt);
      lastBudgetAt = budgetAt;
      var uncappedBudget = tokenBudget
        + (elapsedBudgetMs * targetUploadBytesPerSecond / (1000 * payloadBytes));
      if (uncappedBudget > 8) {
        result.skippedForSchedulerLag += Math.floor(uncappedBudget - 8);
      }
      tokenBudget = Math.min(8, uncappedBudget);
      var dispatchCount = Math.floor(tokenBudget);
      tokenBudget -= dispatchCount;
      var undispatched = dispatchCount;
      while (dispatchCount > 0 && inFlight.size < 96) {
        sequence += 1;
        result.sent += 1;
        result.bytesUp += payloadBytes;
        var promise = dispatchEcho(sequence);
        inFlight.add(promise);
        result.maxInFlight = Math.max(result.maxInFlight, inFlight.size);
        dispatchCount -= 1;
        undispatched -= 1;
      }
      if (undispatched > 0) result.skippedForBacklog += undispatched;
      await delay(Math.min(50, intervalMs, Math.max(1, endAt - Date.now())));
    }
    await Promise.allSettled(Array.from(inFlight));

    result.activeDurationMs = durationMs;
    result.durationMs = Math.max(1, Date.now() - startedAt);
    result.measuredUpMbitPerSecond = Math.round((result.bytesUp * 8 / durationMs / 1000) * 100) / 100;
    result.measuredDownMbitPerSecond = Math.round((result.bytesDown * 8 / result.durationMs / 1000) * 100) / 100;
    result.achievedUploadRatio = targetUploadBytesPerSecond > 0
      ? Math.round((result.bytesUp / durationMs * 1000 / targetUploadBytesPerSecond) * 1000) / 1000
      : 0;
    result.achievedDownloadRatio = targetDownloadBytesPerSecond > 0
      ? Math.round((result.bytesDown / result.durationMs * 1000 / targetDownloadBytesPerSecond) * 1000) / 1000
      : 0;
    result.latencyMs = {
      p50: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      max: latencies.length ? Math.max.apply(null, latencies) : 0
    };
    result.success = asymmetricSupported
      && result.sent > 0
      && result.received === result.sent
      && result.failed === 0
      && result.responseSizeMismatch === 0
      && result.achievedUploadRatio >= 0.8
      && result.achievedDownloadRatio >= 0.8;
    return result;
  }

  async function runMapServerLoad(states, options) {
    var durationMs = Math.max(1000, Math.min(60000, Number(options.mapLoadDurationMs) || 30000));
    var relayIntervalMs = Math.max(100, Number(options.mapRelayIntervalMs) || 125);
    var fileIntervalMs = Math.max(250, Number(options.mapFileIntervalMs) || 250);
    var result = {
      requestedDurationMs: durationMs,
      durationMs: 0,
      relaySent: 0,
      relayFailed: 0,
      fileRequested: 0,
      fileCompleted: 0,
      fileFailed: 0,
      maxFileInFlight: 0,
      errors: [],
      success: false
    };
    if (!states.length) return result;

    var startedAt = Date.now();
    var endAt = startedAt + durationMs;
    var nextRelayAt = startedAt;
    var nextFileAt = startedAt;
    var relaySequence = 0;
    var fileSequence = 0;
    var fileInFlight = new Set();
    var relayPadding = Array(2049).join('m');

    function recordFileRequest(state, sequence) {
      result.fileRequested += 1;
      var promise = request(state, 'FILE_LIST', {
        path: '',
        showall: 0,
        navn: clean(options.username, 100),
        filePriority: 'background',
        fileOrigin: 'connection-diagnostics:map-load',
        fileDeadlineMs: 20000,
        diagnosticSequence: sequence
      }, 20000).then(function () {
        result.fileCompleted += 1;
      }).catch(function (error) {
        result.fileFailed += 1;
        if (result.errors.length < 12) result.errors.push(clean(error && error.message || error));
      });
      fileInFlight.add(promise);
      result.maxFileInFlight = Math.max(result.maxFileInFlight, fileInFlight.size);
      promise.finally(function () { fileInFlight.delete(promise); });
    }

    while (Date.now() < endAt) {
      var now = Date.now();
      while (now >= nextRelayAt) {
        relaySequence += 1;
        var relayState = states[relaySequence % states.length];
        if (sendJson(relayState, {
          type: 'RELAY',
          recipient: clean(options.username, 100),
          payload: 'TSIM_DIAG_MAP_LOAD:' + relaySequence + ':' + relayPadding
        })) result.relaySent += 1;
        else result.relayFailed += 1;
        nextRelayAt += relayIntervalMs;
      }
      if (now >= nextFileAt && fileInFlight.size < 4) {
        fileSequence += 1;
        recordFileRequest(states[fileSequence % states.length], fileSequence);
        nextFileAt += fileIntervalMs;
      }
      await delay(Math.min(50, Math.max(1, endAt - Date.now())));
    }
    await Promise.allSettled(Array.from(fileInFlight));
    result.durationMs = Math.max(1, Date.now() - startedAt);
    result.success = result.relaySent > 0 && result.relayFailed === 0 && result.fileCompleted > 0 && result.fileFailed === 0;
    return result;
  }

  function closeState(state, reason) {
    if (!state) return;
    state.pending.forEach(function (item) {
      root.clearTimeout(item.timer);
      item.reject(new Error(reason || 'Diagnostic socket closed'));
    });
    state.pending.clear();
    if (state.ws) {
      activeSockets.delete(state.ws);
      try {
        if (state.ws.readyState === root.WebSocket.OPEN || state.ws.readyState === root.WebSocket.CONNECTING) {
          state.ws.close(1000, clean(reason || 'diagnostic complete', 100));
        }
      } catch (_) { /* already closed */ }
    }
  }

  function openSocket(index, options) {
    return new Promise(function (resolve, reject) {
      var state = {
        index: index,
        tag: 'diag-shadow-' + clean(options.runId, 40).toLowerCase() + '-' + index + '-' + Date.now().toString(36),
        ws: null,
        openedAt: Date.now(),
        readyAt: 0,
        subscribed: false,
        capabilities: [],
        pending: new Map(),
        queueMarkers: {},
        observedMarkers: {},
        rollWitnesses: [],
        directionalEchoes: new Map(),
        directionalWitnesses: new Map(),
        queueMessages: 0,
        errors: [],
        closes: []
      };
      var settled = false;
      var openTimer = root.setTimeout(function () {
        if (settled) return;
        settled = true;
        closeState(state, 'open timeout');
        reject(new Error('Shadow socket ' + (index + 1) + ' timed out'));
      }, Math.max(2000, Number(options.openTimeoutMs) || 7000));

      try {
        state.ws = new root.WebSocket(options.url || websocketUrl());
        activeSockets.add(state.ws);
      } catch (error) {
        root.clearTimeout(openTimer);
        reject(error);
        return;
      }

      state.ws.addEventListener('message', function (event) {
        var message;
        try { message = JSON.parse(String(event.data || '')); }
        catch (_) { return; }
        if (message.type === 'CONNECTED') {
          if (Array.isArray(message.capabilities)) state.capabilities = message.capabilities.slice(0, 20);
          if (!state.subscribed) {
            state.subscribed = true;
            sendJson(state, { type: 'SUBSCRIBE', browsertag: state.tag, navn: options.username || '' });
          } else if (!state.readyAt) {
            state.readyAt = Date.now();
            if (!settled) {
              settled = true;
              root.clearTimeout(openTimer);
              resolve(state);
            }
          }
          return;
        }
        if (message.type === 'QUEUE_MESSAGE') {
          state.queueMessages += 1;
          var payload = String(message.payload || '');
          var observed = payload.match(/VDIAG-[A-Z0-9-]+/ig) || [];
          observed.forEach(function (marker) {
            state.observedMarkers[marker.toUpperCase()] = Number(state.observedMarkers[marker.toUpperCase()] || 0) + 1;
          });
          (options.markers || []).forEach(function (marker) {
            if (payload.indexOf(marker) >= 0) state.queueMarkers[marker] = Number(state.queueMarkers[marker] || 0) + 1;
          });
        }
        if (message.type === 'DIAGNOSTIC_SCENARIO_ROLL_WITNESS') {
          var witnessMarker = clean(message.marker, 120).toUpperCase();
          if (witnessMarker) {
            state.observedMarkers[witnessMarker] = Number(state.observedMarkers[witnessMarker] || 0) + 1;
          }
          state.rollWitnesses.push({
            at: Number(message.at || Date.now()),
            marker: witnessMarker,
            responseSent: message.responseSent !== false,
            error: clean(message.error, 120)
          });
          if (state.rollWitnesses.length > 40) state.rollWitnesses.shift();
          return;
        }
        if (message.type === 'DIAGNOSTIC_DIRECTIONAL_WITNESS') {
          var witnessKey = directionalKey(message.runId, message.lane, message.sequence);
          state.directionalWitnesses.set(witnessKey, {
            at: Date.now(),
            serverReceivedAt: Number(message.serverReceivedAt || 0),
            witnessSentAt: Number(message.witnessSentAt || 0),
            sourceSendAccepted: message.sourceSendAccepted !== false,
            sourceBufferedBefore: Number(message.sourceBufferedBefore || 0),
            sourceBufferedAfter: Number(message.sourceBufferedAfter || 0)
          });
          return;
        }
        if (message.type === 'DIAGNOSTIC_DIRECTIONAL_PROBE') {
          var echoKey = directionalKey(message.runId, message.lane, message.sequence);
          state.directionalEchoes.set(echoKey, {
            at: Date.now(),
            serverReceivedAt: Number(message.serverReceivedAt || 0),
            serverSentAt: Number(message.serverSentAt || 0)
          });
        }
        settlePending(state, message);
      });

      state.ws.addEventListener('error', function () {
        state.errors.push('WebSocket error');
      });
      state.ws.addEventListener('close', function (event) {
        activeSockets.delete(state.ws);
        state.closes.push({ at: Date.now(), code: Number(event.code || 0), reason: clean(event.reason, 120) });
        if (!settled) {
          settled = true;
          root.clearTimeout(openTimer);
          reject(new Error('Shadow socket ' + (index + 1) + ' closed before subscription'));
        }
      });
    });
  }

  async function run(options) {
    options = options || {};
    var startedAt = Date.now();
    var runId = clean(options.runId || Date.now().toString(36), 40).toUpperCase();
    var connectionCount = Math.max(1, Math.min(6, Number(options.connectionCount) || 4));
    var requestedRollCount = options.rollCount === undefined ? connectionCount : Number(options.rollCount);
    var rollCount = Math.max(0, Math.min(24, Number.isFinite(requestedRollCount) ? requestedRollCount : connectionCount));
    var backgroundTrafficEnabled = options.backgroundTrafficEnabled !== false;
    var mapLoadEnabled = options.mapLoadEnabled !== false;
    var markers = Array.from({ length: rollCount }, function (_unused, index) {
      return 'VDIAG-' + runId + '-SHADOW-' + (index + 1);
    });
    var states = [];
    var openErrors = [];
    var runOptions = Object.assign({}, options, { runId: runId, markers: markers });

    // Subscribe each socket before opening the next. This avoids confusing the
    // server's protection against abandoned pre-subscribe connections.
    for (var index = 0; index < connectionCount; index += 1) {
      try { states.push(await openSocket(index, runOptions)); }
      catch (error) {
        openErrors.push(clean(error && error.message || error));
        break;
      }
    }

    var pingResults = [];
    var beforeStatus = null;
    var afterBurstStatus = null;
    var directResults = [];
    var backgroundTraffic = null;
    var backgroundTrafficPromise = null;
    var mapServerLoad = null;
    var mapServerLoadPromise = null;
    var directionalProbe = null;
    var directionalProbePromise = null;
    var serverScenarioSupported = false;
    var serverScenarioStart = null;
    var serverScenarioStatus = null;
    var serverScenarioStop = null;
    var witnessTail = {
      enabled: !!(options.witnessReleasePromise && typeof options.witnessReleasePromise.then === 'function'),
      requestedMs: Math.max(0, Number(options.witnessTailMs) || 0),
      releaseWaitStartedAt: 0,
      releaseAt: 0,
      releaseWaitMs: 0,
      releaseTimedOut: false,
      skipped: false,
      tailStartedAt: 0,
      tailFinishedAt: 0,
      heldAfterReleaseMs: 0,
      actorActiveAtTailEnd: false
    };
    try {
      if (states.length) {
        if (typeof options.onReady === 'function') {
          try {
            options.onReady({
              openedConnections: states.length,
              requestedConnections: connectionCount,
              capabilities: Array.from(new Set([].concat.apply([], states.map(function (state) { return state.capabilities; }))))
            });
          }
          catch (_) { /* caller notification only */ }
        }
        pingResults = await Promise.all(states.map(function (state) {
          var pingStartedAt = Date.now();
          return request(state, 'PING', {}, 5000).then(function () {
            return { socket: state.index, success: true, durationMs: Date.now() - pingStartedAt };
          }).catch(function (error) {
            return { socket: state.index, success: false, durationMs: Date.now() - pingStartedAt, error: clean(error && error.message || error) };
          });
        }));
        serverScenarioSupported = states.some(function (state) {
          return state.capabilities.indexOf('diagnostic-multiuser-load-v1') >= 0;
        });
        if (serverScenarioSupported) {
          var scenarioDurationMs = Math.max(
            Number(options.backgroundDurationMs) || 0,
            Number(options.mapLoadDurationMs) || 0,
            Number(options.directionalDurationMs) || 0,
            Number(options.minimumOpenMs) || 0,
            Number(options.scenarioDurationMs) || 0,
            5000
          ) + 10000;
          serverScenarioStart = compactScenarioResponse(await request(states[0], 'DIAGNOSTIC_SCENARIO_START', {
            runId: runId,
            durationMs: Math.min(300000, scenarioDurationMs)
          }, 7000).catch(function (error) {
            return { success: false, error: clean(error && error.message || error) };
          }));
        }
        beforeStatus = await request(states[0], 'DIAGNOSTIC_STATUS', {}, 7000).catch(function (error) {
          return { error: clean(error && error.message || error) };
        });
        if (backgroundTrafficEnabled) backgroundTrafficPromise = runBackgroundTraffic(states, runOptions);
        if (mapLoadEnabled) mapServerLoadPromise = runMapServerLoad(states, runOptions);
        if (options.directionalProbeEnabled !== false) directionalProbePromise = runDirectionalProbe(states, runOptions);
        if (typeof options.onLoadStarted === 'function') {
          try {
            options.onLoadStarted({
              at: Date.now(),
              backgroundTrafficEnabled: backgroundTrafficEnabled,
              mapLoadEnabled: mapLoadEnabled,
              directionalProbeEnabled: options.directionalProbeEnabled !== false,
              openedConnections: states.length
            });
          }
          catch (_) { /* caller notification only */ }
        }

        var directPromises = [];
        for (var rollIndex = 0; rollIndex < rollCount; rollIndex += 1) {
          var state = states[rollIndex % states.length];
          var marker = markers[rollIndex];
          var payload = {
            expression: '2d12"SkokkRP Diagnose - ' + marker + '"',
            system: 'generelt',
            navn: clean(options.username, 100),
            browsertag: state.tag,
            targetdefault: 6
          };
          if (state.capabilities.indexOf('roll-result-v1') >= 0) {
            directPromises.push(request(state, 'ROLL', payload, 9000).then(function (message) {
              return { success: true, requestId: message.requestId, source: message.source || '', userId: message.userId || '' };
            }).catch(function (error) {
              return { success: false, error: clean(error && error.message || error) };
            }));
          } else {
            directPromises.push(Promise.resolve({
              success: sendJson(state, Object.assign({ type: 'ROLL' }, payload)),
              unsupported: true
            }));
          }
        }
        directResults = await Promise.all(directPromises);

        var fanoutDeadline = Date.now() + Math.max(2000, Number(options.fanoutTimeoutMs) || 9000);
        while (Date.now() < fanoutDeadline) {
          var complete = states.every(function (state) {
            return markers.every(function (marker) { return Number(state.queueMarkers[marker] || 0) > 0; });
          });
          if (complete) break;
          await delay(100);
        }
      }
    } finally {
      if (backgroundTrafficPromise) backgroundTraffic = await backgroundTrafficPromise;
      if (mapServerLoadPromise) mapServerLoad = await mapServerLoadPromise;
      if (directionalProbePromise) directionalProbe = await directionalProbePromise;
      if (witnessTail.enabled) {
        witnessTail.releaseWaitStartedAt = Date.now();
        var release = await waitForPromise(
          options.witnessReleasePromise,
          Math.max(1000, Number(options.witnessReleaseTimeoutMs) || 240000)
        );
        var releaseValue = release && release.value && typeof release.value === 'object' ? release.value : {};
        witnessTail.releaseWaitMs = Date.now() - witnessTail.releaseWaitStartedAt;
        witnessTail.releaseTimedOut = !!(release && release.timedOut);
        witnessTail.releaseAt = Number(releaseValue.completedAt || 0) || Date.now();
        witnessTail.skipped = !!releaseValue.skipTail;
        if (!witnessTail.skipped && witnessTail.requestedMs > 0) {
          witnessTail.tailStartedAt = Date.now();
          await delay(witnessTail.requestedMs);
          witnessTail.tailFinishedAt = Date.now();
          witnessTail.heldAfterReleaseMs = Math.max(0, witnessTail.tailFinishedAt - witnessTail.releaseAt);
        }
      }
      var minimumOpenMs = Math.max(1000, Number(options.minimumOpenMs) || 11000);
      if (backgroundTrafficEnabled && !mapLoadEnabled && backgroundTraffic && backgroundTraffic.unsupportedReason) {
        minimumOpenMs = 1000;
      }
      var newestOpenedAt = states.reduce(function (latest, state) { return Math.max(latest, Number(state.openedAt || 0)); }, 0);
      if (newestOpenedAt) await delay(Math.max(0, minimumOpenMs - (Date.now() - newestOpenedAt)));
      if (states.length && states[0].ws && states[0].ws.readyState === root.WebSocket.OPEN) {
        afterBurstStatus = await request(states[0], 'DIAGNOSTIC_STATUS', {}, 7000).catch(function (error) {
          return { error: clean(error && error.message || error) };
        });
        if (serverScenarioSupported) {
          serverScenarioStatus = compactScenarioResponse(await request(
            states[0],
            'DIAGNOSTIC_SCENARIO_STATUS',
            { runId: runId },
            7000
          ).catch(function (error) {
              return { success: false, error: clean(error && error.message || error) };
            }));
          witnessTail.actorActiveAtTailEnd = !!(serverScenarioStatus && serverScenarioStatus.active);
          serverScenarioStop = compactScenarioResponse(await request(
            states[0],
            'DIAGNOSTIC_SCENARIO_STOP',
            { runId: runId },
            7000
          ).catch(function (error) {
            return { success: false, error: clean(error && error.message || error) };
          }));
        }
      }
    }

    var fanoutMissing = [];
    states.forEach(function (state) {
      markers.forEach(function (marker) {
        if (!state.queueMarkers[marker]) fanoutMissing.push({ socket: state.index, marker: marker });
      });
    });
    var directRequired = states.some(function (state) { return state.capabilities.indexOf('roll-result-v1') >= 0; });
    var directFailures = directRequired ? directResults.filter(function (item) { return !item.success; }) : [];
    var result = {
      startedAt: startedAt,
      finishedAt: Date.now(),
      durationMs: Math.max(0, Date.now() - startedAt),
      requestedConnections: connectionCount,
      openedConnections: states.length,
      sameAuthenticatedUser: true,
      username: clean(options.username, 100),
      profile: clean(options.profile, 24),
      backgroundTrafficEnabled: backgroundTrafficEnabled,
      mapLoadEnabled: mapLoadEnabled,
      capabilities: Array.from(new Set([].concat.apply([], states.map(function (state) { return state.capabilities; })))),
      markers: markers,
      pings: pingResults,
      directRequired: directRequired,
      directResults: directResults,
      backgroundTraffic: backgroundTraffic,
      mapServerLoad: mapServerLoad,
      directionalProbe: directionalProbe,
      serverScenario: {
        supported: serverScenarioSupported,
        start: serverScenarioStart,
        status: serverScenarioStatus,
        stop: serverScenarioStop
      },
      witnessTail: witnessTail.enabled ? witnessTail : null,
      fanoutMissing: fanoutMissing,
      openErrors: openErrors,
      socketErrors: states.map(function (state) { return { socket: state.index, errors: state.errors.slice(), closes: state.closes.slice() }; }),
      queueCounts: states.map(function (state) {
        return {
          socket: state.index,
          messages: state.queueMessages,
          markers: state.queueMarkers,
          observedMarkers: state.observedMarkers,
          rollWitnesses: state.rollWitnesses.slice(-20)
        };
      }),
      beforeStatus: compactStatus(beforeStatus),
      afterBurstStatus: compactStatus(afterBurstStatus)
    };
    result.success = states.length === connectionCount
      && pingResults.every(function (item) { return item.success; })
      && fanoutMissing.length === 0
      && directFailures.length === 0
      && (!serverScenarioSupported || (
        serverScenarioStart && serverScenarioStart.success && serverScenarioStart.actorUsers === 4 &&
        serverScenarioStatus && serverScenarioStatus.success &&
        serverScenarioStop && serverScenarioStop.success
      ))
      && (!backgroundTrafficEnabled || (backgroundTraffic && backgroundTraffic.success))
      && (!mapServerLoad || mapServerLoad.success)
      && (!directionalProbe || directionalProbe.success);

    states.forEach(function (state) { closeState(state, 'diagnostic complete'); });
    await delay(150);
    return result;
  }

  function closeAll() {
    Array.from(activeSockets).forEach(function (socket) {
      try { socket.close(1000, 'diagnostic stopped'); } catch (_) { /* ignore */ }
    });
    activeSockets.clear();
  }

  root.addEventListener('beforeunload', closeAll);
  root.VellumDiagnosticShadowTransport = { run: run, closeAll: closeAll };
})(window);
