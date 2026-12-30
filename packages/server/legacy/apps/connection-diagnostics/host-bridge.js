(function (root) {
  'use strict';

  var hostWindow = root.parent !== root ? root.parent : (root.opener || null);
  var sequence = 0;
  var pending = new Map();
  var completed = new Map();
  var messageTrace = [];
  var MAX_MESSAGE_TRACE = 240;
  var MAX_COMPLETED_REQUESTS = 120;
  var DIAGNOSTIC_DICE_TIMEOUT_MS = 22000;
  var PRODUCTION_DICE_TIMEOUT_MS = 185000;
  var D6_PRODUCTION_DICE_TIMEOUT_MS = 180000;

  function clean(value, limit) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, limit || 240);
  }

  function markerFrom(value) {
    var text = '';
    if (value && typeof value === 'object') {
      text = [
        value.marker,
        value.expression,
        value.raw,
        value.result,
        value.calculation,
        value.payload
      ].filter(Boolean).join(' ');
    } else {
      text = String(value || '');
    }
    var match = text.match(/VDIAG-[A-Z0-9-]+/i);
    return match ? match[0].toUpperCase() : '';
  }

  function recordMessageTrace(stage, data, metadata) {
    data = data && typeof data === 'object' ? data : {};
    metadata = metadata && typeof metadata === 'object' ? metadata : {};
    var marker = markerFrom(data) || clean(metadata.marker, 120).toUpperCase();
    messageTrace.push({
      at: Date.now(),
      stage: clean(stage, 60),
      type: clean(data.type || metadata.type, 80),
      requestId: clean(data.requestId || metadata.requestId, 120),
      marker: marker,
      productionPath: !!metadata.productionPath,
      success: data.success !== false,
      isPending: !!data.isPending,
      expression: clean(data.expression || metadata.expression, 240),
      raw: clean(data.raw || data.result || data.error || data.deniedReason, 320)
    });
    if (messageTrace.length > MAX_MESSAGE_TRACE) {
      messageTrace.splice(0, messageTrace.length - MAX_MESSAGE_TRACE);
    }
  }

  function rememberCompleted(requestId, item, status) {
    completed.set(requestId, {
      at: Date.now(),
      status: status,
      type: item && item.type || '',
      metadata: item && item.metadata || {}
    });
    while (completed.size > MAX_COMPLETED_REQUESTS) {
      completed.delete(completed.keys().next().value);
    }
  }

  function request(type, payload, timeoutMs, metadata) {
    return new Promise(function (resolve, reject) {
      if (!hostWindow) {
        reject(new Error('VellumOS-verten er ikke tilgjengelig'));
        return;
      }
      var requestId = 'connection_diag_' + Date.now() + '_' + (++sequence);
      var item = {
        resolve: resolve,
        reject: reject,
        timer: null,
        type: type,
        metadata: metadata && typeof metadata === 'object' ? metadata : {}
      };
      var timer = root.setTimeout(function () {
        pending.delete(requestId);
        rememberCompleted(requestId, item, 'timeout');
        if (item.metadata.traceDice) {
          recordMessageTrace('dice-request-timeout', {}, Object.assign({}, item.metadata, {
            type: type,
            requestId: requestId
          }));
        }
        var error = new Error('Tidsavbrudd: ' + type);
        error.requestId = requestId;
        reject(error);
      }, Math.max(1000, Number(timeoutMs) || 10000));
      item.timer = timer;
      pending.set(requestId, item);
      if (item.metadata.traceDice) {
        recordMessageTrace('dice-request-sent', payload, Object.assign({}, item.metadata, {
          type: type,
          requestId: requestId
        }));
      }
      try {
        hostWindow.postMessage(Object.assign({ type: type, requestId: requestId }, payload || {}), '*');
      } catch (error) {
        root.clearTimeout(timer);
        pending.delete(requestId);
        rememberCompleted(requestId, item, 'send-error');
        if (item.metadata.traceDice) {
          recordMessageTrace('dice-request-send-error', { error: error && error.message || error }, Object.assign({}, item.metadata, {
            type: type,
            requestId: requestId
          }));
        }
        reject(error);
      }
    });
  }

  root.addEventListener('message', function (event) {
    if (hostWindow && event.source !== hostWindow) return;
    var data = event && event.data;
    if (!data || typeof data.type !== 'string' || data.type.indexOf('coc-host-') !== 0) return;
    var item = data.requestId && pending.get(data.requestId);
    var previous = data.requestId && completed.get(data.requestId);
    if (data.type === 'coc-host-dice-broadcast') {
      recordMessageTrace('dice-broadcast', data, {});
    }
    if (data.type === 'coc-host-dice-result') {
      var resultStage = item
        ? 'dice-result-matched'
        : (previous
          ? (previous.status === 'resolved' ? 'dice-result-duplicate' : 'dice-result-late')
          : 'dice-result-unmatched');
      recordMessageTrace(resultStage, data, item
        ? item.metadata
        : (previous && previous.metadata || {}));
    } else if (item && item.metadata.traceDice && (data.type === 'coc-host-error' || data.success === false)) {
      recordMessageTrace('dice-request-error', data, item.metadata);
    }
    if (!item) return;
    pending.delete(data.requestId);
    root.clearTimeout(item.timer);
    if (data.type === 'coc-host-error' || data.success === false) {
      rememberCompleted(data.requestId, item, 'error');
      item.reject(new Error(data.error || data.deniedReason || 'Vertskall feilet'));
      return;
    }
    rememberCompleted(data.requestId, item, 'resolved');
    item.resolve(data);
  });

  function buildDicePayload(expression, options) {
    options = options && typeof options === 'object' ? options : {};
    var payload = {
      expression: String(expression || '').slice(0, 200),
      playerName: String(options.playerName || '').slice(0, 100)
    };
    var rollOptions = options.rollOptions && typeof options.rollOptions === 'object'
      ? Object.assign({}, options.rollOptions)
      : {};
    payload.rollOptions = rollOptions;
    if (rollOptions.characterName) payload.characterName = String(rollOptions.characterName).slice(0, 100);
    return payload;
  }

  function cancelDiceRequests(reason) {
    var cancelled = 0;
    pending.forEach(function (item, requestId) {
      if (!item || item.type !== 'coc-app-dice-roll') return;
      pending.delete(requestId);
      root.clearTimeout(item.timer);
      rememberCompleted(requestId, item, 'cancelled');
      recordMessageTrace('dice-request-cancelled', { error: reason || 'Test stopped' }, Object.assign({}, item.metadata, {
        type: item.type,
        requestId: requestId
      }));
      item.reject(new Error(reason || 'Test stoppet'));
      cancelled += 1;
    });
    return cancelled;
  }

  root.ConnectionDiagnosticHost = {
    getInfo: function () {
      return request('coc-app-getInfo', {}, 5000);
    },
    getUserInfo: function () {
      return request('coc-app-get-user-info', {}, 5000);
    },
    getConnectionStatus: function () {
      return request('coc-app-connection-status', {}, 5000).then(function (data) { return data.status || {}; });
    },
    getDiagnosticSnapshot: function () {
      return request('coc-app-diagnostic-snapshot', {}, 15000).then(function (data) { return data.snapshot || {}; });
    },
    getClientMatrix: function () {
      return request('coc-app-diagnostic-client-matrix', {}, 10000).then(function (data) {
        return data.matrix || null;
      });
    },
    getDiceHistory: function (limit) {
      return request('coc-app-dice-history', { limit: Math.max(1, Math.min(50, Number(limit) || 1)) }, 5000)
        .then(function (data) { return data.history || []; });
    },
    subscribeDice: function () {
      return request('coc-app-dice-subscribe', {}, 10000).then(function (data) {
        return data.success !== false;
      });
    },
    rollDice: function (expression, options) {
      options = options && typeof options === 'object' ? options : {};
      var payload = buildDicePayload(expression, options);
      var rollOptions = payload.rollOptions;
      rollOptions.diagnosticProfile = String(options.profile || rollOptions.diagnosticProfile || 'connection').slice(0, 24);
      return request('coc-app-dice-roll', payload, DIAGNOSTIC_DICE_TIMEOUT_MS, {
        traceDice: true,
        marker: markerFrom(expression),
        expression: String(expression || ''),
        productionPath: false
      });
    },
    rollDiceProduction: function (expression, options) {
      var payload = buildDicePayload(expression, options);
      var timeoutMs = Math.max(1000, Number(options && options.timeoutMs) || PRODUCTION_DICE_TIMEOUT_MS);
      return request('coc-app-dice-roll', payload, timeoutMs, {
        traceDice: true,
        marker: markerFrom(expression),
        expression: String(expression || ''),
        productionPath: true
      });
    },
    getMessageTrace: function (options) {
      options = options && typeof options === 'object' ? options : {};
      var sinceAt = Math.max(0, Number(options.sinceAt) || 0);
      var marker = clean(options.marker, 120).toUpperCase();
      var requestId = clean(options.requestId, 120);
      return messageTrace.filter(function (entry) {
        if (sinceAt && Number(entry.at || 0) < sinceAt) return false;
        if (marker && String(entry.marker || '').toUpperCase() !== marker) return false;
        if (requestId && String(entry.requestId || '') !== requestId) return false;
        return true;
      }).map(function (entry) { return Object.assign({}, entry); });
    },
    clearMessageTrace: function () {
      messageTrace = [];
      completed.clear();
    },
    cancelDiceRequests: cancelDiceRequests,
    getProductionDiceTimeoutMs: function (profileId) {
      return String(profileId || '').toLowerCase() === 'd6'
        ? D6_PRODUCTION_DICE_TIMEOUT_MS
        : PRODUCTION_DICE_TIMEOUT_MS;
    },
    compressText: function (text) {
      return request('coc-app-brotli-compress', { text: String(text || '') }, 30000).then(function (data) {
        return {
          base64: String(data.base64 || ''),
          size: Math.max(0, Number(data.size) || 0)
        };
      });
    },
    submitReport: function (report) {
      return request('coc-app-diagnostic-submit', { report: report || {} }, 30000);
    },
    listReports: function () {
      return request('coc-app-diagnostic-report-list', {}, 12000).then(function (data) { return data.reports || []; });
    },
    getReport: function (reportId) {
      return request('coc-app-diagnostic-report-get', { reportId: String(reportId || '') }, 12000)
        .then(function (data) { return data.storedReport || null; });
    },
    saveFile: function (defaultFilename, content, options) {
      options = options && typeof options === 'object' ? options : {};
      return request('coc-app-file-save', {
        defaultFilename: String(defaultFilename || 'vellum-diagnose.json'),
        content: String(content || ''),
        recentApp: String(options.recentApp || 'connection-diagnostics'),
        title: String(options.title || 'Eksporter diagnoserapport'),
        message: String(options.message || 'Velg hvor filen skal lagres.'),
        mimeType: String(options.mimeType || 'application/json'),
        rawText: options.rawText !== false,
        noCompress: options.noCompress !== false,
        allowDownload: options.allowDownload !== false,
        allowHome: options.allowHome !== false,
        allowServer: options.allowServer !== false
      }, 300000);
    }
  };
})(window);
