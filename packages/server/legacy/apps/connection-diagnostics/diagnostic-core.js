(function (root) {
  'use strict';

  function number(value, fallback) {
    value = Number(value);
    return isFinite(value) ? value : (fallback || 0);
  }

  function websocketStatus(snapshot) {
    return snapshot && snapshot.websocket && snapshot.websocket.websocket || {};
  }

  function serverStatus(snapshot) {
    return snapshot && snapshot.serverStatus || {};
  }

  function counterDelta(before, after) {
    var beforeValue = number(before);
    var afterValue = number(after);
    return afterValue >= beforeValue ? afterValue - beforeValue : afterValue;
  }

  function compactMetricBucket(bucket) {
    bucket = bucket && typeof bucket === 'object' ? bucket : {};
    return {
      submitted: number(bucket.submitted),
      started: number(bucket.started),
      completed: number(bucket.completed),
      failed: number(bucket.failed),
      rejected: number(bucket.rejected),
      cancelled: number(bucket.cancelled),
      expired: number(bucket.expired),
      coalesced: number(bucket.coalesced)
    };
  }

  function compactMetricMap(source, limit) {
    source = source && typeof source === 'object' ? source : {};
    var keys = Object.keys(source).sort(function (left, right) {
      var leftBucket = compactMetricBucket(source[left]);
      var rightBucket = compactMetricBucket(source[right]);
      return (rightBucket.submitted + rightBucket.rejected + rightBucket.expired) -
        (leftBucket.submitted + leftBucket.rejected + leftBucket.expired);
    }).slice(0, Math.max(1, number(limit, 20)));
    var result = {};
    keys.forEach(function (key) {
      result[key] = compactMetricBucket(source[key]);
    });
    return result;
  }

  function compactCounterMap(source, limit) {
    source = source && typeof source === 'object' ? source : {};
    var keys = Object.keys(source).sort(function (left, right) {
      return number(source[right]) - number(source[left]);
    }).slice(0, Math.max(1, number(limit, 30)));
    var result = {};
    keys.forEach(function (key) {
      result[String(key).slice(0, 100)] = number(source[key]);
    });
    return result;
  }

  function compactNestedCounterMap(source, limit) {
    source = source && typeof source === 'object' ? source : {};
    var keys = Object.keys(source).sort(function (left, right) {
      var leftTotal = Object.keys(source[left] || {}).reduce(function (sum, key) { return sum + number(source[left][key]); }, 0);
      var rightTotal = Object.keys(source[right] || {}).reduce(function (sum, key) { return sum + number(source[right][key]); }, 0);
      return rightTotal - leftTotal;
    }).slice(0, Math.max(1, number(limit, 20)));
    var result = {};
    keys.forEach(function (key) {
      result[String(key).slice(0, 100)] = compactCounterMap(source[key], 20);
    });
    return result;
  }

  function compactInternalFileHttp(source) {
    if (!source || typeof source !== 'object') return null;
    var errors = source.errors && typeof source.errors === 'object' ? source.errors : {};
    return {
      active: number(source.active),
      queued: number(source.queued),
      maxQueuedObserved: number(source.maxQueuedObserved),
      rejected: number(source.rejected),
      pressure: source.pressure === true,
      pressureReason: String(source.pressureReason || '').slice(0, 80),
      pressureRejected: number(source.pressureRejected),
      realtimePressureActivations: number(source.realtimePressureActivations),
      lastEventLoopLagMs: number(source.lastEventLoopLagMs),
      metrics: compactMetricBucket(source.metrics),
      byCommand: compactMetricMap(source.byCommand, 20),
      byUser: compactMetricMap(source.byUser, 20),
      byOrigin: compactMetricMap(source.byOrigin, 30),
      errors: {
        byCode: compactCounterMap(errors.byCode, 30),
        byKind: compactCounterMap(errors.byKind, 10),
        byCommand: compactNestedCounterMap(errors.byCommand, 20),
        recent: (Array.isArray(errors.recent) ? errors.recent : []).slice(-20).map(function (item) {
          return {
            at: number(item && item.at),
            kind: String(item && item.kind || '').slice(0, 20),
            code: String(item && item.code || '').slice(0, 100),
            command: String(item && item.command || '').slice(0, 40),
            username: String(item && item.username || '').slice(0, 80),
            origin: String(item && item.origin || '').slice(0, 80),
            priority: String(item && item.priority || '').slice(0, 20),
            pathHash: String(item && item.pathHash || '').slice(0, 32),
            pathDepth: number(item && item.pathDepth)
          };
        })
      },
      mkdir: {
        created: number(source.mkdir && source.mkdir.created),
        alreadyExists: number(source.mkdir && source.mkdir.alreadyExists),
        failed: number(source.mkdir && source.mkdir.failed)
      }
    };
  }

  function diffMetricMap(beforeMap, afterMap, limit) {
    beforeMap = beforeMap && typeof beforeMap === 'object' ? beforeMap : {};
    afterMap = afterMap && typeof afterMap === 'object' ? afterMap : {};
    var keys = {};
    Object.keys(beforeMap).forEach(function (key) { keys[key] = true; });
    Object.keys(afterMap).forEach(function (key) { keys[key] = true; });
    var rows = Object.keys(keys).map(function (key) {
      var before = compactMetricBucket(beforeMap[key]);
      var after = compactMetricBucket(afterMap[key]);
      var bucket = {};
      Object.keys(after).forEach(function (field) {
        bucket[field] = counterDelta(before[field], after[field]);
      });
      return { key: key, bucket: bucket };
    }).filter(function (entry) {
      return Object.keys(entry.bucket).some(function (field) { return entry.bucket[field] > 0; });
    }).sort(function (left, right) {
      return (right.bucket.submitted + right.bucket.rejected + right.bucket.expired + right.bucket.failed) -
        (left.bucket.submitted + left.bucket.rejected + left.bucket.expired + left.bucket.failed);
    }).slice(0, Math.max(1, number(limit, 20)));
    var result = {};
    rows.forEach(function (entry) { result[entry.key] = entry.bucket; });
    return result;
  }

  function summarizeFileQueueDelta(before, after, currentUsername) {
    before = before && typeof before === 'object' ? before : {};
    after = after && typeof after === 'object' ? after : {};
    var fullByUser = diffMetricMap(before.byUser, after.byUser, 20);
    var fullByOrigin = diffMetricMap(before.byOrigin, after.byOrigin, 30);
    function rejectionMap(source) {
      var result = {};
      Object.keys(source).forEach(function (key) {
        var bucket = source[key] || {};
        var rejected = number(bucket.rejected);
        var expired = number(bucket.expired);
        if (!rejected && !expired) return;
        result[key] = {
          rejected: rejected,
          expired: expired,
          total: rejected + expired
        };
      });
      return result;
    }
    var byUser = rejectionMap(fullByUser);
    var byOrigin = rejectionMap(fullByOrigin);
    var currentKey = String(currentUsername || '').trim().toLowerCase();
    var currentFull = compactMetricBucket(currentKey && fullByUser[currentKey]);
    var currentUser = {
      rejected: currentFull.rejected,
      expired: currentFull.expired,
      total: currentFull.rejected + currentFull.expired
    };
    var globalRejected = counterDelta(before.rejected, after.rejected);
    var currentUserRejected = currentUser.total;
    function diffCounterMap(beforeMap, afterMap) {
      beforeMap = beforeMap && typeof beforeMap === 'object' ? beforeMap : {};
      afterMap = afterMap && typeof afterMap === 'object' ? afterMap : {};
      var keys = {};
      Object.keys(beforeMap).forEach(function (key) { keys[key] = true; });
      Object.keys(afterMap).forEach(function (key) { keys[key] = true; });
      var result = {};
      Object.keys(keys).forEach(function (key) {
        var value = counterDelta(beforeMap[key], afterMap[key]);
        if (value > 0) result[key] = value;
      });
      return result;
    }
    function diffNestedCounterMap(beforeMap, afterMap) {
      beforeMap = beforeMap && typeof beforeMap === 'object' ? beforeMap : {};
      afterMap = afterMap && typeof afterMap === 'object' ? afterMap : {};
      var keys = {};
      Object.keys(beforeMap).forEach(function (key) { keys[key] = true; });
      Object.keys(afterMap).forEach(function (key) { keys[key] = true; });
      var result = {};
      Object.keys(keys).forEach(function (key) {
        var diff = diffCounterMap(beforeMap[key], afterMap[key]);
        if (Object.keys(diff).length) result[key] = diff;
      });
      return result;
    }
    var beforeErrors = before.errors && typeof before.errors === 'object' ? before.errors : {};
    var afterErrors = after.errors && typeof after.errors === 'object' ? after.errors : {};
    return {
      globalRejected: globalRejected,
      currentUserRejected: currentUserRejected,
      otherUsersRejected: Math.max(0, globalRejected - currentUserRejected),
      currentUsername: currentKey,
      currentUser: currentUser,
      byUser: byUser,
      byOrigin: byOrigin,
      errors: {
        byCode: diffCounterMap(beforeErrors.byCode, afterErrors.byCode),
        byKind: diffCounterMap(beforeErrors.byKind, afterErrors.byKind),
        byCommand: diffNestedCounterMap(beforeErrors.byCommand, afterErrors.byCommand),
        recent: (Array.isArray(afterErrors.recent) ? afterErrors.recent : []).filter(function (item) {
          return number(item && item.at) > number(beforeErrors.recent && beforeErrors.recent.length
            ? beforeErrors.recent[beforeErrors.recent.length - 1].at : 0);
        }).slice(-20)
      },
      mkdir: {
        created: counterDelta(before.mkdir && before.mkdir.created, after.mkdir && after.mkdir.created),
        alreadyExists: counterDelta(before.mkdir && before.mkdir.alreadyExists, after.mkdir && after.mkdir.alreadyExists),
        failed: counterDelta(before.mkdir && before.mkdir.failed, after.mkdir && after.mkdir.failed)
      }
    };
  }

  function classifySnapshot(snapshot) {
    var ws = websocketStatus(snapshot);
    var server = serverStatus(snapshot);
    var ping = snapshot && snapshot.ping || {};
    return {
      websocket: ws.connected ? 'ok' : 'error',
      subscription: ws.fullySubscribed && ws.serverConfirmed ? 'ok' : (ws.connected ? 'warn' : 'error'),
      server: ping.success && !server.error ? 'ok' : 'error',
      detail: {
        websocket: ws.connected ? 'Åpen' : (ws.connecting ? 'Kobler til' : 'Frakoblet'),
        subscription: ws.fullySubscribed ? 'Serverbekreftet' : (ws.subscribed ? 'Ikke serverbekreftet' : 'Mangler'),
        server: ping.success ? number(ping.roundTripMs) + ' ms' : (ping.error || server.error || 'Ingen respons')
      }
    };
  }

  function compactSnapshot(snapshot) {
    var ws = websocketStatus(snapshot);
    var server = serverStatus(snapshot);
    var serverLoad = server.server || {};
    var runtime = server.runtime || {};
    var clientPerformance = snapshot && snapshot.vellum && snapshot.vellum.performance || {};
    var clientCpu = clientPerformance.cpu || {};
    var clientGpu = clientPerformance.gpu || {};
    var clientMemory = clientPerformance.memory || {};
    var connectionState = serverLoad.connectionState || {};
    var rollCorrelation = serverLoad.rollCorrelation || {};
    var queueDelivery = serverLoad.queueDelivery || {};
    var diagnosticScenario = serverLoad.diagnosticScenario || {};
    var watchdog = server.watchdog || {};
    var watchdogEvents = Array.isArray(watchdog.healthEvents) ? watchdog.healthEvents : [];
    var lastWatchdogEvent = watchdogEvents.length ? watchdogEvents[watchdogEvents.length - 1] : null;
    return {
      capturedAt: number(snapshot && snapshot.capturedAt, Date.now()),
      hostProcessingMs: number(snapshot && snapshot.hostProcessingMs),
      online: snapshot && snapshot.online !== false,
      pingMs: number(snapshot && snapshot.ping && snapshot.ping.roundTripMs),
      pingOk: !!(snapshot && snapshot.ping && snapshot.ping.success),
      connected: !!ws.connected,
      fullySubscribed: !!ws.fullySubscribed,
      serverConfirmed: !!ws.serverConfirmed,
      diagnosticSchemaVersion: number(server.diagnosticSchemaVersion),
      serverCapabilities: Array.isArray(ws.serverCapabilities) && ws.serverCapabilities.length
        ? ws.serverCapabilities.slice(0, 20)
        : (Array.isArray(server.capabilities) ? server.capabilities.slice(0, 20) : []),
      reconnectAttempts: number(ws.reconnectAttempts),
      lastConnectAt: number(ws.lastConnectAt),
      lastDisconnectAt: number(ws.lastDisconnectAt),
      lastFullySubscribedAt: number(ws.lastFullySubscribedAt),
      lastSessionRefreshAt: number(ws.lastSessionRefreshAt),
      pendingRequests: number(ws.pendingRequests),
      relayQueue: number(snapshot && snapshot.websocket && snapshot.websocket.appRelayQueueLength),
      diceQueue: number(snapshot && snapshot.websocket && snapshot.websocket.diceRollQueueDepth),
      diceQueueOldestMs: number(snapshot && snapshot.rollDiagnostics && snapshot.rollDiagnostics.appHostDiceRollQueueOldestMs),
      diceQueueActiveMs: number(snapshot && snapshot.rollDiagnostics && snapshot.rollDiagnostics.appHostDiceRollActiveMs),
      sharedIp: server.sharedIp || null,
      rollHttp: serverLoad.rollHttp || null,
      rollCorrelation: rollCorrelation ? {
        pending: number(rollCorrelation.pending),
        currentUserPending: number(rollCorrelation.currentUserPending),
        oldestPendingMs: number(rollCorrelation.oldestPendingMs),
        totals: rollCorrelation.totals || null
      } : null,
      queueDelivery: queueDelivery ? {
        totals: queueDelivery.totals || null,
        currentUser: queueDelivery.currentUser || null
      } : null,
      internalFileHttp: compactInternalFileHttp(serverLoad.internalFileHttp),
      watchdog: {
        available: watchdog.available === true,
        stale: watchdog.stale === true,
        lastTickAt: number(watchdog.lastTickAt),
        tsimFailureSince: number(watchdog.tsimFailureSince),
        tsimOutageSince: number(watchdog.tsimOutageSince),
        lastTsimRestartAt: number(watchdog.lastTsimRestartAt),
        restartAttempts: number(watchdog.restartAttempts && watchdog.restartAttempts.tsim),
        latestEventSequence: number(lastWatchdogEvent && lastWatchdogEvent.sequence),
        latestEventAt: number(lastWatchdogEvent && lastWatchdogEvent.at),
        latestEventType: String(lastWatchdogEvent && lastWatchdogEvent.type || '').slice(0, 80),
        localHealthOk: !!(watchdog.lastTsimProbe && watchdog.lastTsimProbe.healthy)
      },
      connectionState: connectionState ? {
        total: number(connectionState.total),
        authenticatedUsers: number(connectionState.authenticatedUsers),
        realAuthenticatedUsers: number(connectionState.realAuthenticatedUsers),
        syntheticUsers: number(connectionState.syntheticUsers),
        syntheticSockets: number(connectionState.syntheticSockets),
        gmUsers: number(connectionState.gmUsers),
        nonGmUsers: number(connectionState.nonGmUsers),
        hasThreePlayersAndGm: !!connectionState.hasThreePlayersAndGm,
        realHasThreePlayersAndGm: !!connectionState.realHasThreePlayersAndGm,
        syntheticHasThreePlayersAndGm: !!connectionState.syntheticHasThreePlayersAndGm,
        unsubscribed: number(connectionState.unsubscribed),
        staleConnections: number(connectionState.staleConnections),
        bufferedConnections: number(connectionState.bufferedConnections),
        totalBufferedBytes: number(connectionState.totalBufferedBytes),
        currentUser: connectionState.currentUser || null
      } : null,
      diagnosticScenario: diagnosticScenario ? {
        active: !!diagnosticScenario.active,
        runId: String(diagnosticScenario.runId || '').slice(0, 40),
        startedAt: number(diagnosticScenario.startedAt),
        expiresAt: number(diagnosticScenario.expiresAt),
        actorUsers: number(diagnosticScenario.actorUsers),
        actorSockets: number(diagnosticScenario.actorSockets),
        roles: diagnosticScenario.roles || null,
        metrics: diagnosticScenario.metrics || null
      } : null,
      runtime: runtime ? {
        startedAt: number(runtime.startedAt),
        uptimeMs: number(runtime.uptimeMs),
        cpuPercent: number(runtime.cpuPercent),
        rssBytes: number(runtime.memory && runtime.memory.rssBytes),
        eventLoopLagMs: number(runtime.eventLoopLag && runtime.eventLoopLag.currentMs),
        eventLoopLagP95Ms: number(runtime.eventLoopLag && runtime.eventLoopLag.p95Ms),
        eventLoopLagMaxMs: number(runtime.eventLoopLag && runtime.eventLoopLag.maxMs),
        eventLoopLagPeaks: (Array.isArray(runtime.eventLoopLag && runtime.eventLoopLag.recentPeaks)
          ? runtime.eventLoopLag.recentPeaks : []).slice(-20).map(function (item) {
          return { at: number(item && item.at), lagMs: number(item && item.lagMs) };
        })
      } : null,
      clientPerformance: clientPerformance ? {
        cpuPercent: number(clientCpu.estimatedLoadPercent),
        eventLoopLagMs: number(clientCpu.eventLoopLagMs),
        eventLoopLoadPercent: number(clientCpu.eventLoopLoadPercent),
        longTaskPercent: number(clientCpu.longTaskPercent),
        gpuPercent: number(clientGpu.estimatedLoadPercent),
        heapUsedBytes: number(clientMemory.usedJSHeapSize),
        heapTotalBytes: number(clientMemory.totalJSHeapSize)
      } : null,
      serverConnections: number(serverLoad.connections),
      serverUsers: number(serverLoad.users)
    };
  }

  function percentile(values, ratio) {
    var sorted = (values || []).map(Number).filter(isFinite).sort(function (a, b) { return a - b; });
    if (!sorted.length) return 0;
    var index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1));
    return sorted[index];
  }

  function summarize(samples, options) {
    samples = Array.isArray(samples) ? samples : [];
    options = options && typeof options === 'object' ? options : {};
    var pings = samples.filter(function (item) { return item.pingOk; }).map(function (item) { return item.pingMs; });
    var capturedTimes = samples.map(function (item) { return number(item && item.capturedAt); }).filter(function (value) { return value > 0; });
    var observedFrom = number(options.startedAt) || (capturedTimes.length ? Math.min.apply(null, capturedTimes) : 0);
    var observedUntil = number(options.finishedAt) || (capturedTimes.length ? Math.max.apply(null, capturedTimes) : Number.MAX_SAFE_INTEGER);
    function distinctWebsocketTimes(key) {
      var seen = {};
      samples.forEach(function (sample) {
        var value = number(sample && sample[key]);
        if (value >= observedFrom && value <= observedUntil) seen[String(value)] = value;
      });
      return Object.keys(seen).map(function (value) { return seen[value]; }).sort(function (left, right) { return left - right; });
    }
    var websocketDisconnectTimes = distinctWebsocketTimes('lastDisconnectAt');
    var websocketConnectTimes = distinctWebsocketTimes('lastConnectAt');
    var websocketReconnectTimes = websocketConnectTimes.filter(function (connectAt) {
      return websocketDisconnectTimes.some(function (disconnectAt) { return disconnectAt < connectAt; });
    });
    var recoveredWebsocketDisconnects = websocketDisconnectTimes.filter(function (disconnectAt) {
      return websocketReconnectTimes.some(function (connectAt) { return connectAt > disconnectAt; });
    }).length;
    function deltaCounter(section, key) {
      var delta = 0;
      var previousValue = null;
      var previousRuntime = 0;
      samples.forEach(function (sample) {
        var currentValue = number(sample[section] && sample[section].totals && sample[section].totals[key]);
        var currentRuntime = number(sample.runtime && sample.runtime.startedAt);
        if (previousValue !== null && (!previousRuntime || !currentRuntime || previousRuntime === currentRuntime) && currentValue >= previousValue) {
          delta += currentValue - previousValue;
        }
        previousValue = currentValue;
        previousRuntime = currentRuntime;
      });
      return delta;
    }
    var runtimeSegments = [];
    var runtimeRestarts = [];
    samples.forEach(function (sample) {
      var serverStartedAt = number(sample.runtime && sample.runtime.startedAt);
      if (!serverStartedAt) return;
      var capturedAt = number(sample.capturedAt);
      var current = runtimeSegments.length ? runtimeSegments[runtimeSegments.length - 1] : null;
      if (!current || current.serverStartedAt !== serverStartedAt) {
        if (current) {
          runtimeRestarts.push({
            observedAt: capturedAt,
            previousServerStartedAt: current.serverStartedAt,
            serverStartedAt: serverStartedAt,
            previousLastObservedAt: current.lastObservedAt
          });
        }
        current = {
          serverStartedAt: serverStartedAt,
          firstObservedAt: capturedAt,
          lastObservedAt: capturedAt,
          samples: 0
        };
        runtimeSegments.push(current);
      }
      current.lastObservedAt = capturedAt;
      current.samples += 1;
    });
    var peakByTimestamp = {};
    samples.forEach(function (sample) {
      var peaks = sample && sample.runtime && sample.runtime.eventLoopLagPeaks;
      (Array.isArray(peaks) ? peaks : []).forEach(function (peak) {
        var at = number(peak && peak.at);
        var lagMs = number(peak && peak.lagMs);
        if (at && lagMs && at >= observedFrom && at <= observedUntil) {
          var existing = peakByTimestamp[String(at)];
          if (!existing || lagMs > existing.lagMs) peakByTimestamp[String(at)] = { at: at, lagMs: lagMs };
        }
      });
    });
    var allEventLoopLagPeaks = Object.keys(peakByTimestamp).map(function (key) { return peakByTimestamp[key]; })
      .sort(function (left, right) { return left.at - right.at; });
    var worstEventLoopLagPeak = allEventLoopLagPeaks.reduce(function (worst, peak) {
      return !worst || peak.lagMs > worst.lagMs ? peak : worst;
    }, null);
    var eventLoopLagPeaks = allEventLoopLagPeaks.slice().sort(function (left, right) {
      return right.lagMs - left.lagMs || left.at - right.at;
    }).slice(0, 20).sort(function (left, right) { return left.at - right.at; });
    var recentEventLoopLagPeaks = allEventLoopLagPeaks.slice(-20);
    var maxObservedEventLoopLagMs = samples.reduce(function (max, item) {
      return Math.max(max, number(item.runtime && item.runtime.eventLoopLagMs));
    }, number(worstEventLoopLagPeak && worstEventLoopLagPeak.lagMs));
    return {
      samples: samples.length,
      failedPings: samples.filter(function (item) { return !item.pingOk; }).length,
      disconnected: samples.filter(function (item) { return !item.connected; }).length,
      unsubscribed: samples.filter(function (item) { return !item.fullySubscribed; }).length,
      websocketDisconnectEvents: websocketDisconnectTimes.length,
      websocketReconnectEvents: websocketReconnectTimes.length,
      websocketRecoveredDisconnects: recoveredWebsocketDisconnects,
      websocketUnrecoveredDisconnects: Math.max(0, websocketDisconnectTimes.length - recoveredWebsocketDisconnects),
      pingAverageMs: pings.length ? Math.round(pings.reduce(function (sum, value) { return sum + value; }, 0) / pings.length) : 0,
      pingP95Ms: percentile(pings, 0.95),
      maxReconnectAttempts: samples.reduce(function (max, item) { return Math.max(max, number(item.reconnectAttempts)); }, 0),
      serverRestarted: runtimeRestarts.length > 0,
      serverRestartCount: runtimeRestarts.length,
      serverRuntimeSegments: runtimeSegments,
      serverRestarts: runtimeRestarts,
      watchdogUnavailableSamples: samples.filter(function (item) { return item.watchdog && !item.watchdog.available; }).length,
      watchdogStaleSamples: samples.filter(function (item) { return item.watchdog && item.watchdog.stale; }).length,
      localHealthDownSamples: samples.filter(function (item) { return item.watchdog && item.watchdog.available && !item.watchdog.localHealthOk; }).length,
      maxActiveRollHttp: samples.reduce(function (max, item) { return Math.max(max, number(item.rollHttp && item.rollHttp.active)); }, 0),
      maxOldestRollHttpMs: samples.reduce(function (max, item) { return Math.max(max, number(item.rollHttp && item.rollHttp.oldestActiveMs)); }, 0),
      maxConnections: samples.reduce(function (max, item) { return Math.max(max, number(item.connectionState && item.connectionState.total, item.serverConnections)); }, 0),
      maxAuthenticatedUsers: samples.reduce(function (max, item) { return Math.max(max, number(item.connectionState && item.connectionState.authenticatedUsers, item.serverUsers)); }, 0),
      maxRealAuthenticatedUsers: samples.reduce(function (max, item) { return Math.max(max, number(item.connectionState && item.connectionState.realAuthenticatedUsers)); }, 0),
      maxSyntheticUsers: samples.reduce(function (max, item) { return Math.max(max, number(item.connectionState && item.connectionState.syntheticUsers)); }, 0),
      maxSyntheticSockets: samples.reduce(function (max, item) { return Math.max(max, number(item.connectionState && item.connectionState.syntheticSockets)); }, 0),
      observedThreePlayersAndGm: samples.some(function (item) { return !!(item.connectionState && item.connectionState.hasThreePlayersAndGm); }),
      threePlayersAndGmSamples: samples.filter(function (item) { return !!(item.connectionState && item.connectionState.hasThreePlayersAndGm); }).length,
      observedRealThreePlayersAndGm: samples.some(function (item) { return !!(item.connectionState && item.connectionState.realHasThreePlayersAndGm); }),
      observedSyntheticThreePlayersAndGm: samples.some(function (item) { return !!(item.connectionState && item.connectionState.syntheticHasThreePlayersAndGm); }),
      syntheticThreePlayersAndGmSamples: samples.filter(function (item) {
        return !!(item.connectionState && item.connectionState.syntheticHasThreePlayersAndGm);
      }).length,
      maxPendingRollResults: samples.reduce(function (max, item) { return Math.max(max, number(item.rollCorrelation && item.rollCorrelation.pending)); }, 0),
      maxCurrentUserPendingRollResults: samples.reduce(function (max, item) { return Math.max(max, number(item.rollCorrelation && item.rollCorrelation.currentUserPending)); }, 0),
      maxAppDiceQueueDepth: samples.reduce(function (max, item) { return Math.max(max, number(item.diceQueue)); }, 0),
      maxAppDiceQueueOldestMs: samples.reduce(function (max, item) { return Math.max(max, number(item.diceQueueOldestMs)); }, 0),
      maxEventLoopLagMs: maxObservedEventLoopLagMs,
      eventLoopLagPeaks: eventLoopLagPeaks,
      recentEventLoopLagPeaks: recentEventLoopLagPeaks,
      worstEventLoopLagPeak: worstEventLoopLagPeak,
      maxProcessCpuPercent: samples.reduce(function (max, item) { return Math.max(max, number(item.runtime && item.runtime.cpuPercent)); }, 0),
      maxClientEventLoopLagMs: samples.reduce(function (max, item) { return Math.max(max, number(item.clientPerformance && item.clientPerformance.eventLoopLagMs)); }, 0),
      maxClientEventLoopLoadPercent: samples.reduce(function (max, item) { return Math.max(max, number(item.clientPerformance && item.clientPerformance.eventLoopLoadPercent)); }, 0),
      maxClientCpuPercent: samples.reduce(function (max, item) { return Math.max(max, number(item.clientPerformance && item.clientPerformance.cpuPercent)); }, 0),
      maxClientLongTaskPercent: samples.reduce(function (max, item) { return Math.max(max, number(item.clientPerformance && item.clientPerformance.longTaskPercent)); }, 0),
      queuePushesDelta: deltaCounter('queueDelivery', 'pushes'),
      queueNoMatchDelta: deltaCounter('queueDelivery', 'noMatch'),
      queueSendShortfallDelta: deltaCounter('queueDelivery', 'sendShortfall'),
      rollCorrelationRegisteredDelta: deltaCounter('rollCorrelation', 'registered'),
      rollCorrelationResolvedDelta: deltaCounter('rollCorrelation', 'resolved'),
      rollCorrelationTimeoutsDelta: deltaCounter('rollCorrelation', 'timeouts'),
      rollCorrelationErrorsDelta: deltaCounter('rollCorrelation', 'errors')
    };
  }

  function isRollFailure(item) {
    if (!item) return true;
    if (item.error) return true;
    if (item.receivePath && item.receivePath.ok === false) return true;
    return !!(item.stages && item.stages.ok === false);
  }

  function compactRollStages(stages) {
    stages = stages || {};
    var failures = [];
    var warnings = [];
    var queuePathComplete = stages.queuePathComplete === true
      || (!!stages.queueMessageReceived && !!stages.queueHandlerCompleted && !!stages.historyStored);
    var bridgeResponseComplete = !!stages.appBridgeSucceeded
      && !!stages.diceValuesReadable
      && !stages.pending;
    var resultPath = String(stages.resultPath || (
      stages.directResultReceived
        ? 'direct'
        : (queuePathComplete ? 'queue-history' : (bridgeResponseComplete ? 'bridge-response' : 'missing'))
    ));
    [
      'serverCompleted',
      'appBridgeResponded',
      'appBridgeSucceeded',
      'diceValuesReadable'
    ].forEach(function (key) {
      if (!stages[key]) failures.push(key);
    });
    if (resultPath === 'missing') {
      if (stages.directResultSupported !== false && !stages.directResultReceived) failures.push('directResultReceived');
      ['queueMessageReceived', 'queueHandlerCompleted', 'historyStored'].forEach(function (key) {
        if (!stages[key]) failures.push(key);
      });
    } else if (!stages.directResultReceived) {
      if (stages.directResultSupported !== false) warnings.push('directResultReceived');
      if (resultPath === 'bridge-response') warnings.push('transportEvidenceIncomplete');
    }
    if (stages.pending) failures.push('pending');
    if (stages.queueProcessingError) failures.push('queueProcessingError');
    if (stages.recoveryAttempted && !stages.recoverySucceeded) warnings.push('recoveryIncomplete');
    return {
      ok: stages.ok !== false,
      resultPath: resultPath,
      directResult: stages.directResultReceived ? 'received' : (stages.directResultSupported === false ? 'legacy-fallback' : 'missing'),
      failures: failures,
      warnings: warnings,
      recovery: stages.recoveryAttempted
        ? (stages.recoverySucceeded ? 'succeeded' : (stages.recoveryFailed ? 'failed' : 'attempted'))
        : 'not-used',
      queueProcessingError: String(stages.queueProcessingError || '').slice(0, 180),
    };
  }

  function compactRollLedger(rolls) {
    return (Array.isArray(rolls) ? rolls : []).map(function (item, index) {
      var compact = {
        index: index,
        at: number(item && item.at),
        profile: String(item && item.profile || '').slice(0, 24),
        scenario: String(item && item.scenario || 'standard').slice(0, 40),
        marker: String(item && item.marker || '').slice(0, 100),
        durationMs: number(item && item.durationMs),
        level: String(item && item.level || ''),
        error: String(item && item.error || '').slice(0, 240),
        failed: isRollFailure(item),
        stages: compactRollStages(item && item.stages)
      };
      var scheduledDelayMs = number(item && item.scheduledDelayMs);
      var actualIntervalMs = number(item && item.actualIntervalMs);
      var loadWindowStartedAt = number(item && item.loadWindowStartedAt);
      var scheduledLoadOffsetMs = number(item && item.scheduledLoadOffsetMs);
      var actualLoadOffsetMs = number(item && item.actualLoadOffsetMs);
      var burstId = String(item && item.burstId || '').slice(0, 40);
      if (scheduledDelayMs) compact.scheduledDelayMs = scheduledDelayMs;
      if (actualIntervalMs) compact.actualIntervalMs = actualIntervalMs;
      if (loadWindowStartedAt) {
        compact.loadWindowStartedAt = loadWindowStartedAt;
        compact.scheduledLoadOffsetMs = scheduledLoadOffsetMs;
        compact.actualLoadOffsetMs = actualLoadOffsetMs;
        compact.loadScheduleIndex = number(item && item.loadScheduleIndex);
        compact.scheduleKind = String(item && item.scheduleKind || '').slice(0, 20);
        compact.burstIndex = number(item && item.burstIndex);
        compact.burstSize = number(item && item.burstSize);
      }
      if (burstId) {
        compact.burstId = burstId;
        compact.burstIndex = number(item && item.burstIndex);
        compact.burstSize = number(item && item.burstSize);
      }
      if (item && item.receivePath) {
        compact.receivePath = String(item.receivePath.classification || '').slice(0, 80);
        compact.receivePathOk = item.receivePath.ok !== false;
        compact.witnessReceived = !!item.receivePath.witnessReceived;
      }
      return compact;
    });
  }

  function summarizeRolls(rolls) {
    rolls = Array.isArray(rolls) ? rolls : [];
    var ledger = compactRollLedger(rolls);
    var summary = {
      total: ledger.length,
      ok: ledger.filter(function (item) { return !item.failed; }).length,
      failed: ledger.filter(function (item) { return item.failed; }).length,
      errors: ledger.filter(function (item) { return item.level === 'error'; }).length,
      warnings: ledger.filter(function (item) { return item.level === 'warn'; }).length,
      byProfile: {},
      byScenario: {},
      stageFailures: {},
      firstFailure: ledger.find(function (item) { return item.failed; }) || null,
      lastFailure: ledger.slice().reverse().find(function (item) { return item.failed; }) || null
    };
    ledger.forEach(function (item) {
      var profile = item.profile || 'unknown';
      var scenario = item.scenario || 'standard';
      summary.byProfile[profile] = summary.byProfile[profile] || { total: 0, failed: 0 };
      summary.byScenario[scenario] = summary.byScenario[scenario] || { total: 0, failed: 0 };
      summary.byProfile[profile].total += 1;
      summary.byScenario[scenario].total += 1;
      if (item.failed) {
        summary.byProfile[profile].failed += 1;
        summary.byScenario[scenario].failed += 1;
        (item.stages && item.stages.failures || []).forEach(function (key) {
          summary.stageFailures[key] = number(summary.stageFailures[key]) + 1;
        });
      }
    });
    return summary;
  }

  function flattenDiceValues(value, sides) {
    var out = [];
    (Array.isArray(value) ? value : [value]).forEach(function visit(item) {
      if (Array.isArray(item)) {
        item.forEach(visit);
        return;
      }
      var parsed = parseInt(item, 10);
      if (isFinite(parsed) && parsed >= 1 && parsed <= sides) out.push(parsed);
    });
    return out;
  }

  function parseDiceText(value, expectedCount, sides) {
    var text = String(value || '');
    if (!text) return [];
    var grouped = [];
    text.replace(/\((\d{1,3}(?:\s*[,+]\s*\d{1,3})+)\)/g, function (_all, values) {
      values.split(/[,+]/).forEach(function (part) {
        var parsed = parseInt(part.trim(), 10);
        if (isFinite(parsed) && parsed >= 1 && parsed <= sides) grouped.push(parsed);
      });
      return '';
    });
    if (grouped.length >= expectedCount) return grouped.slice(0, expectedCount);

    var rollPart = text.indexOf('#') >= 0 ? (text.split('#')[2] || text) : text;
    var equalsParts = rollPart.split('=');
    if (equalsParts.length >= 3) {
      var betweenEquals = [];
      equalsParts.slice(1, -1).join('=').replace(/\b(\d{1,3})\b/g, function (_all, numberText) {
        var parsed = parseInt(numberText, 10);
        if (parsed >= 1 && parsed <= sides) betweenEquals.push(parsed);
        return '';
      });
      if (betweenEquals.length >= expectedCount) return betweenEquals.slice(0, expectedCount);
    }

    var colonValues = [];
    rollPart.replace(/(?:^|\|)[^:|]*:([0-9,\s+]+)/g, function (_all, values) {
      values.split(/[,\s+]+/).forEach(function (part) {
        var parsed = parseInt(part, 10);
        if (isFinite(parsed) && parsed >= 1 && parsed <= sides) colonValues.push(parsed);
      });
      return '';
    });
    return colonValues.length >= expectedCount ? colonValues.slice(0, expectedCount) : [];
  }

  function extractDiceValues(response, expectedCount, sides) {
    expectedCount = Math.max(1, number(expectedCount, 1));
    sides = Math.max(2, number(sides, 6));
    var candidates = [];
    if (response && typeof response === 'object') {
      candidates.push(response.diceValues, response.diceRolls, response.raw, response.calculation, response.result, response.text);
      if (response.parsed) {
        candidates.push(response.parsed.diceValues, response.parsed.diceRolls, response.parsed.raw, response.parsed.calculation);
      }
    } else {
      candidates.push(response);
    }
    for (var index = 0; index < candidates.length; index += 1) {
      var candidate = candidates[index];
      var values = Array.isArray(candidate)
        ? flattenDiceValues(candidate, sides)
        : parseDiceText(candidate, expectedCount, sides);
      if (values.length >= expectedCount) return values.slice(0, expectedCount);
    }
    return [];
  }

  function diagnosticEntries(snapshot, key) {
    var diagnostics = snapshot && snapshot.rollDiagnostics || {};
    return Array.isArray(diagnostics[key]) ? diagnostics[key] : [];
  }

  function entryText(entry) {
    return [
      entry && entry.expression,
      entry && entry.payload,
      entry && entry.matchedExpression,
      entry && entry.matchedRaw,
      entry && entry.latestRaw,
      entry && entry.expectedExpression
    ].filter(Boolean).join(' ');
  }

  function entryBelongsToRoll(entry, marker, requestId, startedAt, finishedAt) {
    var at = number(entry && entry.at);
    if (at && startedAt && at < startedAt - 1000) return false;
    if (at && finishedAt && at > finishedAt + 5000) return false;
    if (requestId && String(entry && entry.requestId || '') === String(requestId)) return true;
    return !!(marker && entryText(entry).indexOf(marker) >= 0);
  }

  function historyEntryBelongsToRoll(entry, marker) {
    if (!entry || !marker) return false;
    return [entry.expression, entry.raw, entry.calculation, entry.result]
      .filter(Boolean)
      .join(' ')
      .indexOf(marker) >= 0;
  }

  function analyzeRoll(profile, context) {
    profile = profile || {};
    context = context || {};
    var response = context.response || null;
    var requestId = response && response.requestId || context.requestId || '';
    var marker = String(profile.marker || '');
    var startedAt = number(context.startedAt);
    var finishedAt = number(context.finishedAt, Date.now());
    var snapshot = context.snapshot || {};
    var transport = diagnosticEntries(snapshot, 'transport').filter(function (entry) {
      return entryBelongsToRoll(entry, marker, '', startedAt, finishedAt);
    });
    var embedded = diagnosticEntries(snapshot, 'embedded').filter(function (entry) {
      return entryBelongsToRoll(entry, marker, requestId, startedAt, finishedAt);
    });
    var history = Array.isArray(context.historyAfter) ? context.historyAfter : diagnosticEntries(snapshot, 'historyTail');
    if (!history.length && snapshot.rollDiagnostics && Array.isArray(snapshot.rollDiagnostics.historyTail)) {
      history = snapshot.rollDiagnostics.historyTail;
    }
    var stages = transport.map(function (entry) { return entry.stage; });
    var embeddedStages = embedded.map(function (entry) { return entry.stage; });
    var diceValues = extractDiceValues(response, profile.expectedDice, profile.sides);
    var bridgeResponded = !!context.bridgeResponded;
    var bridgeSucceeded = bridgeResponded && !!response && response.success !== false;
    var directResultReceived = stages.indexOf('direct-result-received') >= 0
      || embeddedStages.indexOf('direct-result-match') >= 0;
    var advertisedCapabilities = websocketStatus(snapshot).serverCapabilities;
    var directResultSupported = directResultReceived || (
      Array.isArray(advertisedCapabilities) && advertisedCapabilities.indexOf('roll-result-v1') >= 0
    );
    var queueMessageReceived = stages.indexOf('queue-received') >= 0;
    var queueHandlerCompleted = stages.indexOf('queue-processed') >= 0;
    var queueProcessingErrorEntry = transport.find(function (entry) {
      return entry.stage === 'queue-process-error' || entry.stage === 'message-handler-error';
    });
    var historyStored = history.some(function (entry) { return historyEntryBelongsToRoll(entry, marker); });
    var diceValuesReadable = diceValues.length >= Math.max(1, number(profile.expectedDice, 1));
    var pending = !!(response && response.isPending);
    var queuePathComplete = queueMessageReceived && queueHandlerCompleted && historyStored;
    var bridgeResponseComplete = bridgeSucceeded && diceValuesReadable && !pending;
    var resultPath = directResultReceived
      ? 'direct'
      : (queuePathComplete ? 'queue-history' : (bridgeResponseComplete ? 'bridge-response' : 'missing'));
    var recoveryAttempted = embeddedStages.indexOf('direct-result-recovery-start') >= 0;
    var recoverySucceeded = embeddedStages.indexOf('direct-result-recovery-match') >= 0;
    var recoveryFailed = embeddedStages.indexOf('direct-result-recovery-failed') >= 0;
    var serverCompleted = directResultReceived || queueMessageReceived || bridgeResponseComplete;
    var result = {
      serverCompleted: serverCompleted,
      directResultSupported: directResultSupported,
      directResultReceived: directResultReceived,
      queueMessageReceived: queueMessageReceived,
      queueHandlerCompleted: queueHandlerCompleted,
      historyStored: historyStored,
      queuePathComplete: queuePathComplete,
      resultPath: resultPath,
      appBridgeResponded: bridgeResponded,
      appBridgeSucceeded: bridgeSucceeded,
      diceValuesReadable: diceValuesReadable,
      diceValues: diceValues,
      pending: pending,
      queueProcessingError: queueProcessingErrorEntry && String(queueProcessingErrorEntry.error || '') || '',
      recoveryAttempted: recoveryAttempted,
      recoverySucceeded: recoverySucceeded,
      recoveryFailed: recoveryFailed,
      transportEvents: transport.length,
      embeddedEvents: embedded.length
    };
    result.ok = result.serverCompleted
      && result.appBridgeSucceeded
      && result.diceValuesReadable
      && result.resultPath !== 'missing'
      && !result.pending
      && !result.queueProcessingError;
    result.level = result.ok
      ? (result.directResultReceived && (!result.recoveryAttempted || result.recoverySucceeded) ? 'ok' : 'warn')
      : ((!result.serverCompleted || !result.appBridgeResponded || !result.appBridgeSucceeded || !result.diceValuesReadable) ? 'error' : 'warn');
    return result;
  }

  function analyzeReceivePath(profile, context) {
    profile = profile || {};
    context = context || {};
    var stages = context.stages || analyzeRoll(profile, context);
    var trace = Array.isArray(context.trace) ? context.trace : [];
    var response = context.response || null;
    var witnessSockets = Array.from(new Set((Array.isArray(context.witnessSockets) ? context.witnessSockets : [])
      .map(function (value) { return number(value); })
      .filter(function (value) { return value >= 0; })));
    var sentEntry = trace.find(function (entry) { return entry && entry.stage === 'dice-request-sent'; }) || null;
    var matchedEntries = trace.filter(function (entry) { return entry && entry.stage === 'dice-result-matched'; });
    var unmatchedEntries = trace.filter(function (entry) { return entry && entry.stage === 'dice-result-unmatched'; });
    var lateEntries = trace.filter(function (entry) { return entry && entry.stage === 'dice-result-late'; });
    var duplicateEntries = trace.filter(function (entry) { return entry && entry.stage === 'dice-result-duplicate'; });
    var broadcastEntries = trace.filter(function (entry) { return entry && entry.stage === 'dice-broadcast'; });
    var timeoutEntries = trace.filter(function (entry) { return entry && entry.stage === 'dice-request-timeout'; });
    var expectedRequestId = String(sentEntry && sentEntry.requestId || response && response.requestId || '');
    var bridgeResponded = !!context.bridgeResponded;
    var pending = !!(response && response.isPending);
    var bridgeDeliveredReadableResult = bridgeResponded
      && !!response
      && response.success !== false
      && !pending
      && !!stages.diceValuesReadable;
    var serverObserved = witnessSockets.length > 0
      || !!stages.serverCompleted
      || !!stages.queueMessageReceived
      || !!stages.historyStored;
    var classification = 'healthy';
    var detail = 'Produksjonssvaret kom tilbake til appen';

    if (!bridgeDeliveredReadableResult) {
      if (serverObserved && lateEntries.length) {
        classification = 'late-host-result-after-app-timeout';
        detail = 'Resultatet ble observert etter at appbroen hadde gitt opp';
      } else if (serverObserved && unmatchedEntries.length && !matchedEntries.length) {
        classification = 'host-result-request-id-mismatch';
        detail = 'Resultatet kom til iframe-vinduet med en requestId som ikke matchet ventende kast';
      } else if (serverObserved && pending) {
        classification = 'host-returned-pending-after-server-result';
        detail = 'Verten bekreftet sending, men returnerte pending selv om resultatet var observert';
      } else if (serverObserved && !matchedEntries.length && !bridgeResponded) {
        classification = 'host-to-app-result-handoff-missing';
        detail = 'Server eller vitne så resultatet, men vertsresultatet kom ikke tilbake til appbroen';
      } else if (serverObserved && matchedEntries.length && !stages.diceValuesReadable) {
        classification = 'app-result-unreadable';
        detail = 'Vertsresultatet traff riktig requestId, men appen kunne ikke lese terningverdiene';
      } else if (serverObserved) {
        classification = 'sender-result-path-failed';
        detail = 'Resultatet finnes på serversiden, men den lokale svarveien fullførte ikke';
      } else if (stages.queueMessageReceived && !stages.historyStored) {
        classification = 'local-queue-processing-failed';
        detail = 'Kømeldingen kom lokalt, men ble ikke lagret eller behandlet';
      } else {
        classification = 'server-or-upstream-result-missing';
        detail = 'Ingen uavhengig observasjon av resultatet ble funnet';
      }
    }

    return {
      ok: bridgeDeliveredReadableResult,
      level: bridgeDeliveredReadableResult ? 'ok' : 'error',
      classification: classification,
      detail: detail,
      productionPath: !!(sentEntry && sentEntry.productionPath),
      serverObserved: serverObserved,
      witnessReceived: witnessSockets.length > 0,
      witnessSockets: witnessSockets,
      historyStored: !!stages.historyStored,
      queueMessageReceived: !!stages.queueMessageReceived,
      queueHandlerCompleted: !!stages.queueHandlerCompleted,
      appBridgeResponded: bridgeResponded,
      appBridgePending: pending,
      diceValuesReadable: !!stages.diceValuesReadable,
      hostResultMatched: matchedEntries.length > 0,
      hostResultUnmatched: unmatchedEntries.length > 0,
      hostResultLate: lateEntries.length > 0,
      hostResultDuplicate: duplicateEntries.length > 0,
      hostBroadcastObserved: broadcastEntries.length > 0,
      bridgeTimedOut: timeoutEntries.length > 0,
      recoveryAttempted: !!stages.recoveryAttempted,
      recoverySucceeded: !!stages.recoverySucceeded,
      recoveryFailed: !!stages.recoveryFailed,
      expectedRequestId: expectedRequestId,
      matchedRequestIds: matchedEntries.map(function (entry) { return String(entry.requestId || ''); }).filter(Boolean).slice(0, 8),
      unmatchedRequestIds: unmatchedEntries.map(function (entry) { return String(entry.requestId || ''); }).filter(Boolean).slice(0, 8),
      lateRequestIds: lateEntries.map(function (entry) { return String(entry.requestId || ''); }).filter(Boolean).slice(0, 8),
      traceEvents: trace.length
    };
  }

  function summarizeReceivePathTests(tests) {
    tests = Array.isArray(tests) ? tests : [];
    var summary = {
      total: tests.length,
      ok: 0,
      failed: 0,
      witnessConfirmedFailures: 0,
      requestIdMismatches: 0,
      lateHostResults: 0,
      pendingAfterServerResult: 0,
      recoveryAttempts: 0,
      recoverySucceeded: 0,
      recoveryFailed: 0,
      byClassification: {},
      firstFailure: null,
      lastFailure: null
    };
    tests.forEach(function (item) {
      var receivePath = item && item.receivePath || {};
      var classification = String(receivePath.classification || 'unknown');
      summary.byClassification[classification] = number(summary.byClassification[classification]) + 1;
      if (receivePath.recoveryAttempted) summary.recoveryAttempts += 1;
      if (receivePath.recoverySucceeded) summary.recoverySucceeded += 1;
      if (receivePath.recoveryFailed) summary.recoveryFailed += 1;
      if (receivePath.ok) {
        summary.ok += 1;
        return;
      }
      summary.failed += 1;
      if (receivePath.serverObserved || receivePath.witnessReceived) summary.witnessConfirmedFailures += 1;
      if (classification === 'host-result-request-id-mismatch') summary.requestIdMismatches += 1;
      if (classification === 'late-host-result-after-app-timeout') summary.lateHostResults += 1;
      if (classification === 'host-returned-pending-after-server-result') summary.pendingAfterServerResult += 1;
      var compact = {
        at: number(item && item.at),
        marker: String(item && item.marker || '').slice(0, 120),
        scenario: String(item && item.scenario || '').slice(0, 60),
        durationMs: number(item && item.durationMs),
        classification: classification,
        detail: String(receivePath.detail || '').slice(0, 240),
        witnessSockets: Array.isArray(receivePath.witnessSockets) ? receivePath.witnessSockets.slice(0, 6) : [],
        expectedRequestId: String(receivePath.expectedRequestId || '').slice(0, 120)
      };
      if (!summary.firstFailure) summary.firstFailure = compact;
      summary.lastFailure = compact;
    });
    return summary;
  }

  function compactReceivePathTest(item) {
    item = item || {};
    var compact = {
      at: number(item.at),
      startedAt: number(item.startedAt),
      marker: String(item.marker || '').slice(0, 120),
      scenario: String(item.scenario || '').slice(0, 60),
      durationMs: number(item.durationMs),
      expression: String(item.expression || '').slice(0, 240),
      playerName: String(item.playerName || '').slice(0, 100),
      sourceName: String(item.sourceName || '').slice(0, 100),
      productionSystem: String(item.productionSystem || '').slice(0, 24),
      productionTimeoutMs: number(item.productionTimeoutMs),
      transportShape: String(item.transportShape || '').slice(0, 60),
      loadWindowStartedAt: number(item.loadWindowStartedAt),
      scheduledLoadOffsetMs: number(item.scheduledLoadOffsetMs),
      actualLoadOffsetMs: number(item.actualLoadOffsetMs),
      loadScheduleIndex: number(item.loadScheduleIndex),
      scheduleKind: String(item.scheduleKind || '').slice(0, 20),
      burstIndex: number(item.burstIndex),
      burstSize: number(item.burstSize),
      bridgeResponded: !!item.bridgeResponded,
      error: String(item.error || '').slice(0, 240),
      response: item.response || null,
      stages: item.stages || null,
      receivePath: item.receivePath || null,
      hostMessageTrace: (Array.isArray(item.hostMessageTrace) ? item.hostMessageTrace : []).slice(-40).map(function (entry) {
        return {
          at: number(entry && entry.at),
          stage: String(entry && entry.stage || '').slice(0, 60),
          type: String(entry && entry.type || '').slice(0, 80),
          requestId: String(entry && entry.requestId || '').slice(0, 120),
          marker: String(entry && entry.marker || '').slice(0, 120),
          productionPath: !!(entry && entry.productionPath),
          success: entry && entry.success !== false,
          isPending: !!(entry && entry.isPending),
          expression: String(entry && entry.expression || '').slice(0, 240),
          raw: String(entry && entry.raw || '').slice(0, 320)
        };
      })
    };
    return compact;
  }

  function compactRollFailureDetail(item) {
    var compact = compactReceivePathTest(item);
    compact.profile = String(item && item.profile || '').slice(0, 24);
    compact.label = String(item && item.label || '').slice(0, 80);
    compact.pending = !!(item && item.pending);
    compact.loginUsername = String(item && item.loginUsername || '').slice(0, 100);
    compact.failureEvidence = item && item.failureEvidence || null;
    return compact;
  }

  function trimSnapshotDiagnostics(snapshot, limit) {
    var diagnostics = snapshot && snapshot.rollDiagnostics;
    if (!diagnostics) return;
    ['embedded', 'transport'].forEach(function (key) {
      if (Array.isArray(diagnostics[key])) diagnostics[key] = diagnostics[key].slice(-limit);
    });
    if (Array.isArray(diagnostics.historyTail)) diagnostics.historyTail = diagnostics.historyTail.slice(-Math.min(8, limit));
  }

  function fitReport(report, maxChars) {
    maxChars = Math.max(10000, number(maxChars, 60000));
    var originalRolls = Array.isArray(report.rollTests) ? report.rollTests.slice(-120) : [];
    var originalReceivePathTests = (Array.isArray(report.receivePathTests) ? report.receivePathTests : [])
      .slice(-12)
      .map(compactReceivePathTest);
    report.rollFailureDetails = (Array.isArray(report.rollFailureDetails) ? report.rollFailureDetails : [])
      .slice(-20)
      .map(compactRollFailureDetail);
    if (!report.rollSummary) report.rollSummary = summarizeRolls(originalRolls);
    if (!Array.isArray(report.rollLedger)) report.rollLedger = compactRollLedger(originalRolls);
    if (!Array.isArray(report.rollFailures)) report.rollFailures = report.rollLedger.filter(function (item) { return item.failed; });
    report.receivePathTests = originalReceivePathTests;
    if (!report.receivePathSummary) report.receivePathSummary = summarizeReceivePathTests(originalReceivePathTests);
    if (report.connectionLifecycle && typeof report.connectionLifecycle === 'object') {
      report.connectionLifecycle = Object.assign({}, report.connectionLifecycle, {
        events: (Array.isArray(report.connectionLifecycle.events) ? report.connectionLifecycle.events : []).slice(-30)
      });
    }
    if (!Array.isArray(report.eventFailures)) {
      report.eventFailures = (Array.isArray(report.events) ? report.events : []).filter(function (item) {
        return item && (item.level === 'error' || item.level === 'warn');
      }).map(function (item) {
        return {
          at: number(item.at),
          stage: String(item.stage || '').slice(0, 100),
          level: String(item.level || ''),
          detail: String(item.detail || '').slice(0, 240),
          durationMs: number(item.durationMs)
        };
      });
    }
    report.events = Array.isArray(report.events) ? report.events.slice(-120) : [];
    report.productionTimeline = Array.isArray(report.productionTimeline) ? report.productionTimeline.slice(-400) : [];
    report.samples = Array.isArray(report.samples) ? report.samples.slice(-160) : [];
    if (report.serverLifecycle && Array.isArray(report.serverLifecycle.events)) {
      report.serverLifecycle.events = report.serverLifecycle.events.slice(-80);
    }
    report.loadWindows = Array.isArray(report.loadWindows) ? report.loadWindows.slice(-80) : [];
    var minimumRetainedLoadWindows = report.mode === 'quick'
      ? Math.min(3, report.loadWindows.length)
      : Math.min(2, report.loadWindows.length);
    if (!Array.isArray(report.failedLoadWindows)) {
      report.failedLoadWindows = report.loadWindows.filter(function (item) {
        return item && item.success === false && !item.unsupported;
      });
    }
    report.failedLoadWindows = report.failedLoadWindows.slice(-20);
    report.rollTests = originalRolls.slice(-60);
    var earlyDebugLimit = 20;
    while (JSON.stringify(report).length > maxChars && earlyDebugLimit > 8) {
      trimSnapshotDiagnostics(report.firstSnapshot, earlyDebugLimit);
      trimSnapshotDiagnostics(report.latestSnapshot, earlyDebugLimit);
      earlyDebugLimit = Math.floor(earlyDebugLimit / 2);
    }
    while (JSON.stringify(report).length > maxChars && report.rollTests.some(function (item) { return !isRollFailure(item); })) {
      var successIndex = report.rollTests.findIndex(function (item) { return !isRollFailure(item); });
      report.rollTests.splice(successIndex, 1);
    }
    while (JSON.stringify(report).length > maxChars && report.rollTests.length > 3) report.rollTests.shift();
    while (JSON.stringify(report).length > maxChars && report.events.length > 20) report.events.shift();
    while (JSON.stringify(report).length > maxChars && report.productionTimeline.length > 100) {
      var informationalTimelineIndex = report.productionTimeline.findIndex(function (entry) {
        return entry && String(entry.severity || 'info') === 'info';
      });
      report.productionTimeline.splice(informationalTimelineIndex >= 0 ? informationalTimelineIndex : 0, 1);
    }
    while (JSON.stringify(report).length > maxChars && report.samples.length > 20) report.samples.shift();
    while (JSON.stringify(report).length > maxChars && report.serverLifecycle && report.serverLifecycle.events.length > 20) {
      report.serverLifecycle.events.shift();
    }
    while (JSON.stringify(report).length > maxChars && report.loadWindows.length > 4) report.loadWindows.shift();
    while (JSON.stringify(report).length > maxChars && report.receivePathTests.length > 4 && report.receivePathTests.some(function (item) {
      return item && item.receivePath && item.receivePath.ok;
    })) {
      var healthyReceiveIndex = report.receivePathTests.findIndex(function (item) {
        return item && item.receivePath && item.receivePath.ok;
      });
      report.receivePathTests.splice(healthyReceiveIndex, 1);
    }
    var debugLimit = 20;
    while (JSON.stringify(report).length > maxChars && debugLimit >= 2) {
      trimSnapshotDiagnostics(report.firstSnapshot, debugLimit);
      trimSnapshotDiagnostics(report.latestSnapshot, debugLimit);
      debugLimit = Math.floor(debugLimit / 2);
    }
    while (JSON.stringify(report).length > maxChars && report.rollTests.length) report.rollTests.shift();
    while (JSON.stringify(report).length > maxChars && report.events.length > 4) report.events.shift();
    while (JSON.stringify(report).length > maxChars && report.productionTimeline.length > 30) report.productionTimeline.shift();
    while (JSON.stringify(report).length > maxChars && report.samples.length > 4) report.samples.shift();
    while (JSON.stringify(report).length > maxChars && report.loadWindows.length > minimumRetainedLoadWindows) report.loadWindows.shift();
    if (JSON.stringify(report).length > maxChars && report.firstSnapshot) {
      report.firstSnapshot = compactSnapshot(report.firstSnapshot);
    }
    if (JSON.stringify(report).length > maxChars && report.latestSnapshot) {
      report.latestSnapshot = compactSnapshot(report.latestSnapshot);
    }
    if (JSON.stringify(report).length > maxChars) {
      report.transportTruncated = true;
      report.eventFailures = Array.isArray(report.eventFailures) ? report.eventFailures.slice(-30) : [];
      report.rollFailures = Array.isArray(report.rollFailures) ? report.rollFailures.slice(-30) : [];
      report.rollFailureDetails = (Array.isArray(report.rollFailureDetails) ? report.rollFailureDetails : []).slice(-20).map(function (item) {
        var compact = Object.assign({}, item || {});
        compact.hostMessageTrace = (Array.isArray(compact.hostMessageTrace) ? compact.hostMessageTrace : []).slice(-16);
        if (compact.failureEvidence) {
          compact.failureEvidence = Object.assign({}, compact.failureEvidence, {
            embedded: (Array.isArray(compact.failureEvidence.embedded) ? compact.failureEvidence.embedded : []).slice(-12),
            transport: (Array.isArray(compact.failureEvidence.transport) ? compact.failureEvidence.transport : []).slice(-12)
          });
        }
        return compact;
      });
      report.receivePathTests = (Array.isArray(report.receivePathTests) ? report.receivePathTests : []).slice(-8).map(function (item) {
        var compact = compactReceivePathTest(item);
        compact.hostMessageTrace = compact.hostMessageTrace.slice(-16);
        return compact;
      });
      report.loadWindows = (Array.isArray(report.loadWindows) ? report.loadWindows : []).slice(-6).map(function (item) {
        var compact = Object.assign({}, item || {});
        delete compact.beforeStatus;
        delete compact.afterBurstStatus;
        return compact;
      });
      report.failedLoadWindows = (Array.isArray(report.failedLoadWindows) ? report.failedLoadWindows : []).map(function (item) {
        var compact = Object.assign({}, item || {});
        delete compact.beforeStatus;
        delete compact.afterBurstStatus;
        return compact;
      });
      if (report.shadowTest && typeof report.shadowTest === 'object') {
        report.shadowTest = Object.assign({}, report.shadowTest);
        delete report.shadowTest.beforeStatus;
        delete report.shadowTest.afterBurstStatus;
        report.shadowTest.fanoutMissingDetails = Array.isArray(report.shadowTest.fanoutMissingDetails)
          ? report.shadowTest.fanoutMissingDetails.slice(-10) : [];
        report.shadowTest.directResults = Array.isArray(report.shadowTest.directResults)
          ? report.shadowTest.directResults.slice(-10) : [];
        report.shadowTest.hostRollEvidence = Array.isArray(report.shadowTest.hostRollEvidence)
          ? report.shadowTest.hostRollEvidence.slice(-10) : [];
      }
    }
    if (JSON.stringify(report).length > maxChars) report.firstSnapshot = null;
    if (JSON.stringify(report).length > maxChars) report.latestSnapshot = null;
    if (JSON.stringify(report).length > maxChars && Array.isArray(report.rollLedger)) {
      var failedLedger = report.rollLedger.filter(function (item) { return item && item.failed; }).slice(-30);
      var successfulLedger = report.rollLedger.filter(function (item) { return item && !item.failed; }).slice(-30);
      report.rollLedger = failedLedger.concat(successfulLedger).sort(function (left, right) {
        return number(left && left.at) - number(right && right.at);
      });
    }
    if (JSON.stringify(report).length > maxChars) report.shadowTest = null;
    if (JSON.stringify(report).length > maxChars) {
      var essential = {
        schema: report.schema,
        appVersion: report.appVersion,
        runId: report.runId,
        mode: report.mode,
        startedAt: report.startedAt,
        finishedAt: report.finishedAt,
        durationMs: report.durationMs,
        page: report.page,
        summary: report.summary,
        serverLifecycle: report.serverLifecycle ? {
          summary: report.serverLifecycle.summary,
          events: Array.isArray(report.serverLifecycle.events) ? report.serverLifecycle.events.slice(-30) : []
        } : null,
        connectionLifecycle: report.connectionLifecycle ? {
          disconnects: number(report.connectionLifecycle.disconnects),
          reconnects: number(report.connectionLifecycle.reconnects),
          recovered: number(report.connectionLifecycle.recovered),
          unrecovered: number(report.connectionLifecycle.unrecovered),
          events: Array.isArray(report.connectionLifecycle.events) ? report.connectionLifecycle.events.slice(-20) : []
        } : null,
        fileQueueSummary: report.fileQueueSummary || null,
        rollSummary: report.rollSummary,
        rollFailures: Array.isArray(report.rollFailures) ? report.rollFailures.slice(-20) : [],
        rollFailureDetails: Array.isArray(report.rollFailureDetails) ? report.rollFailureDetails.slice(-10) : [],
        receivePathSummary: report.receivePathSummary,
        receivePathTests: Array.isArray(report.receivePathTests) ? report.receivePathTests.slice(-8) : [],
        eventFailures: Array.isArray(report.eventFailures) ? report.eventFailures.slice(-20) : [],
        subscriptionAck: report.subscriptionAck,
        serverCapabilities: report.serverCapabilities,
        preflight: report.preflight,
        loadProfile: report.loadProfile,
        loadWindows: Array.isArray(report.loadWindows) ? report.loadWindows.slice(-4) : [],
        failedLoadWindows: Array.isArray(report.failedLoadWindows) ? report.failedLoadWindows.slice(-10) : [],
        productionTimeline: Array.isArray(report.productionTimeline) ? report.productionTimeline.slice(-80) : [],
        samples: Array.isArray(report.samples) ? report.samples.slice(-4) : [],
        transportTruncated: true
      };
      Object.keys(report).forEach(function (key) { delete report[key]; });
      Object.keys(essential).forEach(function (key) { report[key] = essential[key]; });
    }
    while (JSON.stringify(report).length > maxChars && report.samples && report.samples.length) report.samples.shift();
    while (JSON.stringify(report).length > maxChars && report.serverLifecycle && report.serverLifecycle.events && report.serverLifecycle.events.length > 5) {
      report.serverLifecycle.events.shift();
    }
    while (JSON.stringify(report).length > maxChars && report.eventFailures && report.eventFailures.length) report.eventFailures.shift();
    while (JSON.stringify(report).length > maxChars && report.productionTimeline && report.productionTimeline.length > 10) report.productionTimeline.shift();
    while (JSON.stringify(report).length > maxChars && report.rollFailures && report.rollFailures.length) report.rollFailures.shift();
    while (JSON.stringify(report).length > maxChars && report.rollFailureDetails && report.rollFailureDetails.length > 1) {
      report.rollFailureDetails.shift();
    }
    if (JSON.stringify(report).length > maxChars && report.rollFailureDetails && report.rollFailureDetails.length) {
      var retainedFailure = report.rollFailureDetails[0];
      retainedFailure.hostMessageTrace = (retainedFailure.hostMessageTrace || []).slice(-6);
      if (retainedFailure.failureEvidence) {
        retainedFailure.failureEvidence.embedded = (retainedFailure.failureEvidence.embedded || []).slice(-4);
        retainedFailure.failureEvidence.transport = (retainedFailure.failureEvidence.transport || []).slice(-4);
      }
    }
    while (JSON.stringify(report).length > maxChars && report.receivePathTests && report.receivePathTests.length > 1) {
      var removableReceiveIndex = report.receivePathTests.findIndex(function (item) {
        return item && item.receivePath && item.receivePath.ok;
      });
      if (removableReceiveIndex < 0) removableReceiveIndex = 0;
      report.receivePathTests.splice(removableReceiveIndex, 1);
    }
    if (JSON.stringify(report).length > maxChars && report.receivePathTests && report.receivePathTests.length) {
      report.receivePathTests[0].hostMessageTrace = (report.receivePathTests[0].hostMessageTrace || []).slice(-6);
    }
    while (JSON.stringify(report).length > maxChars && report.failedLoadWindows && report.failedLoadWindows.length > 1) report.failedLoadWindows.shift();
    if (JSON.stringify(report).length > maxChars && report.loadWindows) {
      report.loadWindows = report.loadWindows.map(function (item) {
        var compact = Object.assign({}, item || {});
        compact.openErrors = (compact.openErrors || []).slice(0, 2);
        compact.socketErrors = (compact.socketErrors || []).slice(0, 2);
        if (compact.directional) {
          compact.directional = Object.assign({}, compact.directional, {
            perLane: [],
            suspectEvents: (compact.directional.suspectEvents || []).slice(-2)
          });
        }
        return compact;
      });
    }
    while (JSON.stringify(report).length > maxChars && report.loadWindows &&
      report.loadWindows.length > minimumRetainedLoadWindows) report.loadWindows.shift();
    while (JSON.stringify(report).length > maxChars && report.loadWindows && report.loadWindows.length > 1) report.loadWindows.shift();
    return report;
  }

  root.VellumConnectionDiagnosticsCore = {
    classifySnapshot: classifySnapshot,
    compactSnapshot: compactSnapshot,
    summarizeFileQueueDelta: summarizeFileQueueDelta,
    percentile: percentile,
    summarize: summarize,
    summarizeRolls: summarizeRolls,
    compactRollLedger: compactRollLedger,
    isRollFailure: isRollFailure,
    extractDiceValues: extractDiceValues,
    analyzeRoll: analyzeRoll,
    analyzeReceivePath: analyzeReceivePath,
    summarizeReceivePathTests: summarizeReceivePathTests,
    compactReceivePathTest: compactReceivePathTest,
    compactRollFailureDetail: compactRollFailureDetail,
    fitReport: fitReport
  };
})(typeof window !== 'undefined' ? window : this);
