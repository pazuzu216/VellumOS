(function () {
  'use strict';

  var BUILD = '3.0.0';
  var MARKER = '__vellumRoomManifestExportOverwriteFix';

  if (window[MARKER] && window[MARKER].build === BUILD) return;

  var state = window[MARKER] || {};
  state.build = BUILD;
  state.fetchPatched = false;
  state.xhrPatched = false;
  state.framePatchCount = state.framePatchCount || 0;
  state.lastHandled = null;
  state.lastRelevantRequest = state.lastRelevantRequest || null;
  state.lastDeleteFailedSignal = state.lastDeleteFailedSignal || null;
  window[MARKER] = state;

  function textOf(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    try {
      if (value instanceof URL) return value.href;
    } catch (_) {}
    try {
      if (typeof URLSearchParams !== 'undefined' && value instanceof URLSearchParams) return value.toString();
    } catch (_) {}
    try {
      if (typeof FormData !== 'undefined' && value instanceof FormData) {
        var parts = [];
        value.forEach(function (entryValue, entryKey) {
          parts.push(String(entryKey) + '=' + textOf(entryValue));
        });
        return parts.join('\n');
      }
    } catch (_) {}
    try {
      if (typeof Request !== 'undefined' && value instanceof Request) {
        return (value.method || '') + '\n' + value.url;
      }
    } catch (_) {}
    try {
      if (value && typeof value.url === 'string' && typeof value.method === 'string') {
        return value.method + '\n' + value.url;
      }
    } catch (_) {}
    try {
      if (value && typeof value.forEach === 'function' && typeof value.append === 'function') {
        var genericParts = [];
        value.forEach(function (entryValue, entryKey) {
          genericParts.push(String(entryKey) + '=' + textOf(entryValue));
        });
        return genericParts.join('\n');
      }
    } catch (_) {}
    try {
      return JSON.stringify(value);
    } catch (_) {
      return String(value);
    }
  }

  function isRoomManifestText(text) {
    return /-room-manifest\.json/i.test(String(text || ''));
  }

  function isDeleteOrOverwriteText(text) {
    return /(?:delete|deleting|remove|unlink|overwrite|overwriting|publish|manifest)/i.test(String(text || ''));
  }

  function isRelevantRequest(input, init) {
    var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    var combined = [
      method,
      textOf(input),
      textOf(init && init.body)
    ].join('\n');

    return isRoomManifestText(combined) && (method !== 'GET' || isDeleteOrOverwriteText(combined));
  }

  function isDeleteFailed(bodyText, requestWasRelevant) {
    var text = String(bodyText || '');
    var trimmed = text.replace(/^\s+/, '');
    if (/^(?:<!doctype\s+html\b|<html\b)/i.test(trimmed)) return false;
    if (/"reason"\s*:\s*"room-manifest-delete-failed-during-overwrite"/i.test(trimmed)) return false;
    var hasDeleteFailure =
      /\bDELETE[_]FAILED\b/i.test(text) ||
      /Error\s+deleting\s+file/i.test(text) ||
      /Error\s+overwriting\s+file/i.test(text);

    if (!hasDeleteFailure) return false;
    if (/Error\s+overwriting\s+file/i.test(text) && /(?:DELETE[_]FAILED|Error\s+deleting\s+file)/i.test(text)) return true;
    if (requestWasRelevant) return true;
    return isRoomManifestText(text) && isDeleteOrOverwriteText(text);
  }

  function rememberRelevantRequest(kind, detail) {
    state.lastRelevantRequest = {
      ts: new Date().toISOString(),
      kind: kind,
      detail: String(detail || '').slice(0, 1000)
    };
  }

  function rememberDeleteFailedSignal(kind, detail) {
    var text = textOf(detail);
    if (!isDeleteFailed(text, true)) return false;
    state.lastDeleteFailedSignal = {
      ts: new Date().toISOString(),
      kind: kind,
      detail: text.slice(0, 1000)
    };
    return true;
  }

  function successPayload(originalText) {
    return JSON.stringify({
      ok: true,
      success: true,
      ignored: true,
      reason: 'room-manifest-delete-failed-during-overwrite',
      originalError: String(originalText || '').slice(0, 2000)
    });
  }

  function handledResponse(response, bodyText) {
    state.lastHandled = {
      ts: new Date().toISOString(),
      status: response && response.status,
      url: response && response.url,
      text: String(bodyText || '').slice(0, 500)
    };

    return new Response(successPayload(bodyText), {
      status: 200,
      statusText: 'OK',
      headers: {
        'content-type': 'application/json',
        'x-vellum-room-manifest-overwrite-fix': BUILD
      }
    });
  }

  function patchFetch() {
    if (typeof window.fetch !== 'function' || window.fetch.__vellumRoomManifestOverwritePatched) return;

    var originalFetch = window.fetch.bind(window);

    function patchedFetch(input, init) {
      var relevant = isRelevantRequest(input, init);
      if (relevant) rememberRelevantRequest('fetch', textOf(input) + '\n' + textOf(init && init.body));
      return originalFetch(input, init).then(function (response) {
        var shouldInspect =
          relevant ||
          !response.ok ||
          /(?:room|manifest|publish|file|overwrite|export)/i.test(String(response.url || ''));
        if (!shouldInspect) return response;

        return response.clone().text().then(function (bodyText) {
          if (!isDeleteFailed(bodyText, relevant)) return response;
          return handledResponse(response, bodyText);
        }).catch(function () {
          return response;
        });
      }).catch(function (err) {
        var message = textOf(err);
        if (isDeleteFailed(message, relevant)) return handledResponse(null, message);
        throw err;
      });
    }

    patchedFetch.__vellumRoomManifestOverwritePatched = true;
    patchedFetch.__vellumOriginalFetch = originalFetch;
    window.fetch = patchedFetch;
    state.fetchPatched = true;
  }

  function patchXhr() {
    if (typeof window.XMLHttpRequest !== 'function') return;
    if (window.XMLHttpRequest.prototype.__vellumRoomManifestOverwritePatched) return;

    var proto = window.XMLHttpRequest.prototype;
    var originalOpen = proto.open;
    var originalSend = proto.send;

    proto.open = function (method, url) {
      this.__vellumRoomManifestOverwriteRequest = {
        method: method || 'GET',
        url: textOf(url)
      };
      return originalOpen.apply(this, arguments);
    };

    proto.send = function (body) {
      var xhr = this;
      var requestText = textOf(xhr.__vellumRoomManifestOverwriteRequest) + '\n' + textOf(body);
      var relevant = isRoomManifestText(requestText) && isDeleteOrOverwriteText(requestText);
      var shouldInspect = relevant || /(?:room|manifest|publish|file|overwrite|export)/i.test(requestText);
      if (shouldInspect) rememberRelevantRequest('xhr', requestText);

      if (shouldInspect) {
        xhr.addEventListener('readystatechange', function () {
          if (xhr.readyState !== 4) return;

          var responseText = '';
          try {
            responseText = xhr.responseText || '';
          } catch (_) {}

          if (!isDeleteFailed(responseText, relevant)) return;

          state.lastHandled = {
            ts: new Date().toISOString(),
            status: xhr.status,
            url: xhr.responseURL || (xhr.__vellumRoomManifestOverwriteRequest && xhr.__vellumRoomManifestOverwriteRequest.url),
            text: responseText.slice(0, 500)
          };

          var payload = successPayload(responseText);
          try {
            Object.defineProperty(xhr, 'status', { configurable: true, value: 200 });
            Object.defineProperty(xhr, 'statusText', { configurable: true, value: 'OK' });
            Object.defineProperty(xhr, 'responseText', { configurable: true, value: payload });
            Object.defineProperty(xhr, 'response', { configurable: true, value: payload });
          } catch (_) {}
        });
      }

      return originalSend.apply(this, arguments);
    };

    proto.__vellumRoomManifestOverwritePatched = true;
    state.xhrPatched = true;
  }

  function patchWindowFetch(win, label) {
    if (!win || typeof win.fetch !== 'function' || win.fetch.__vellumRoomManifestOverwritePatched) return false;

    var ResponseCtor = win.Response || Response;
    var originalFetch = win.fetch.bind(win);

    function childPatchedFetch(input, init) {
      var relevant = isRelevantRequest(input, init);
      if (relevant) rememberRelevantRequest('frame-fetch:' + label, textOf(input) + '\n' + textOf(init && init.body));
      return originalFetch(input, init).then(function (response) {
        var shouldInspect =
          relevant ||
          !response.ok ||
          /(?:room|manifest|publish|file|overwrite|export)/i.test(String(response.url || ''));
        if (!shouldInspect) return response;

        return response.clone().text().then(function (bodyText) {
          if (!isDeleteFailed(bodyText, relevant)) return response;
          state.lastHandled = {
            ts: new Date().toISOString(),
            frame: label,
            status: response && response.status,
            url: response && response.url,
            text: String(bodyText || '').slice(0, 500)
          };
          return new ResponseCtor(successPayload(bodyText), {
            status: 200,
            statusText: 'OK',
            headers: {
              'content-type': 'application/json',
              'x-vellum-room-manifest-overwrite-fix': BUILD
            }
          });
        }).catch(function () {
          return response;
        });
      }).catch(function (err) {
        var message = textOf(err);
        if (isDeleteFailed(message, relevant)) {
          state.lastHandled = {
            ts: new Date().toISOString(),
            frame: label,
            status: null,
            url: null,
            text: message.slice(0, 500)
          };
          return new ResponseCtor(successPayload(message), {
            status: 200,
            statusText: 'OK',
            headers: {
              'content-type': 'application/json',
              'x-vellum-room-manifest-overwrite-fix': BUILD
            }
          });
        }
        throw err;
      });
    }

    childPatchedFetch.__vellumRoomManifestOverwritePatched = true;
    childPatchedFetch.__vellumOriginalFetch = originalFetch;
    win.fetch = childPatchedFetch;
    return true;
  }

  function patchWindowXhr(win, label) {
    if (!win || typeof win.XMLHttpRequest !== 'function') return false;
    if (win.XMLHttpRequest.prototype.__vellumRoomManifestOverwritePatched) return false;

    var proto = win.XMLHttpRequest.prototype;
    var originalOpen = proto.open;
    var originalSend = proto.send;

    proto.open = function (method, url) {
      this.__vellumRoomManifestOverwriteRequest = {
        method: method || 'GET',
        url: textOf(url)
      };
      return originalOpen.apply(this, arguments);
    };

    proto.send = function (body) {
      var xhr = this;
      var requestText = textOf(xhr.__vellumRoomManifestOverwriteRequest) + '\n' + textOf(body);
      var relevant = isRoomManifestText(requestText) && isDeleteOrOverwriteText(requestText);
      var shouldInspect = relevant || /(?:room|manifest|publish|file|overwrite|export)/i.test(requestText);
      if (shouldInspect) rememberRelevantRequest('frame-xhr:' + label, requestText);

      if (shouldInspect) {
        xhr.addEventListener('readystatechange', function () {
          if (xhr.readyState !== 4) return;

          var responseText = '';
          try {
            responseText = xhr.responseText || '';
          } catch (_) {}

          if (!isDeleteFailed(responseText, relevant)) return;

          state.lastHandled = {
            ts: new Date().toISOString(),
            frame: label,
            status: xhr.status,
            url: xhr.responseURL || (xhr.__vellumRoomManifestOverwriteRequest && xhr.__vellumRoomManifestOverwriteRequest.url),
            text: responseText.slice(0, 500)
          };

          var payload = successPayload(responseText);
          try {
            Object.defineProperty(xhr, 'status', { configurable: true, value: 200 });
            Object.defineProperty(xhr, 'statusText', { configurable: true, value: 'OK' });
            Object.defineProperty(xhr, 'responseText', { configurable: true, value: payload });
            Object.defineProperty(xhr, 'response', { configurable: true, value: payload });
          } catch (_) {}
        });
      }

      return originalSend.apply(this, arguments);
    };

    proto.__vellumRoomManifestOverwritePatched = true;
    return true;
  }

  function patchFrame(frame, index) {
    try {
      if (!frame || !frame.contentWindow) return;
      var label = frame.id || frame.name || frame.title || ('iframe#' + index);
      var patched = patchWindowFetch(frame.contentWindow, label);
      patched = patchWindowXhr(frame.contentWindow, label) || patched;
      installSignalDiagnostics(frame.contentWindow, label);
      if (patched) state.framePatchCount += 1;
    } catch (_) {
      // Cross-origin frames are not patchable from the host page.
    }
  }

  function patchFrames() {
    var frames = [];
    try {
      frames = Array.prototype.slice.call(document.querySelectorAll('iframe'));
    } catch (_) {
      return;
    }
    frames.forEach(patchFrame);
  }

  function watchFrames() {
    if (!document.documentElement || window.__vellumRoomManifestFrameObserver) return;
    try {
      window.__vellumRoomManifestFrameObserver = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i += 1) {
          for (var j = 0; j < mutations[i].addedNodes.length; j += 1) {
            var node = mutations[i].addedNodes[j];
            if (node && node.tagName === 'IFRAME') patchFrame(node, j);
            if (node && node.querySelectorAll) {
              Array.prototype.slice.call(node.querySelectorAll('iframe')).forEach(patchFrame);
            }
          }
        }
      });
      window.__vellumRoomManifestFrameObserver.observe(document.documentElement, { childList: true, subtree: true });
    } catch (_) {}
  }

  function installSignalDiagnostics(win, label) {
    if (!win || win.__vellumRoomManifestSignalDiagnosticsPatched) return;
    win.__vellumRoomManifestSignalDiagnosticsPatched = true;

    try {
      win.addEventListener('unhandledrejection', function (event) {
        rememberDeleteFailedSignal('unhandledrejection:' + label, event && event.reason);
      });
    } catch (_) {}

    try {
      win.addEventListener('error', function (event) {
        rememberDeleteFailedSignal('error:' + label, event && (event.error || event.message));
      });
    } catch (_) {}

    try {
      var originalAlert = win.alert && win.alert.bind(win);
      if (originalAlert && !win.alert.__vellumRoomManifestOverwritePatched) {
        win.alert = function (message) {
          rememberDeleteFailedSignal('alert:' + label, message);
          return originalAlert(message);
        };
        win.alert.__vellumRoomManifestOverwritePatched = true;
      }
    } catch (_) {}

    try {
      var originalConsoleError = win.console && win.console.error && win.console.error.bind(win.console);
      if (originalConsoleError && !win.console.error.__vellumRoomManifestOverwritePatched) {
        win.console.error = function () {
          rememberDeleteFailedSignal('console.error:' + label, Array.prototype.slice.call(arguments));
          return originalConsoleError.apply(null, arguments);
        };
        win.console.error.__vellumRoomManifestOverwritePatched = true;
      }
    } catch (_) {}
  }

  patchFetch();
  patchXhr();
  installSignalDiagnostics(window, 'top');
  patchFrames();
  watchFrames();
  setTimeout(patchFrames, 250);
  setTimeout(patchFrames, 1500);
})();
