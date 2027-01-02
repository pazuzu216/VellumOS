(function () {
  'use strict';

  const pending = new Map();
  let seq = 1;

  function request(type, payload, timeoutMs) {
    if (window.parent === window) {
      return Promise.reject(new Error('VellumOS host is unavailable'));
    }
    return new Promise((resolve, reject) => {
      const id = 'iptv-' + seq++;
      const timer = window.setTimeout(() => {
        pending.delete(id);
        reject(new Error(type + ' timed out'));
      }, Math.max(1000, Number(timeoutMs) || 8000));
      pending.set(id, { resolve, reject, timer });
      window.parent.postMessage(Object.assign({}, payload || {}, {
        type,
        requestId: id
      }), '*');
    });
  }

  function handleMessage(event) {
    if (window.parent !== window && event.source !== window.parent) return;
    const data = event && event.data;
    if (!data || typeof data !== 'object') return;
    const id = data.requestId || data.replyTo;
    if (!id || !pending.has(id)) return;
    const entry = pending.get(id);
    pending.delete(id);
    window.clearTimeout(entry.timer);
    if (data.error) {
      entry.reject(new Error(String(data.error)));
    } else {
      entry.resolve(data.payload !== undefined ? data.payload : data);
    }
  }

  function localGet(key) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      return null;
    }
  }

  function localSet(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      return false;
    }
  }

  const storage = {
    get(key) {
      if (window.parent === window) return Promise.resolve(localGet(key));
      return request('coc-app-storage-get', { key }, 8000)
        .then((response) => response && response.value !== undefined ? response.value : null)
        .catch(() => localGet(key));
    },
    set(key, value) {
      if (window.parent === window) return Promise.resolve(localSet(key, value));
      return request('coc-app-storage-set', { key, value }, 8000)
        .then((response) => response && response.success !== false)
        .catch(() => localSet(key, value));
    }
  };

  function setTitle(title) {
    return request('coc-app-setTitle', { title: String(title || 'Vellum IPTV') }, 4000).catch(() => false);
  }

  function toast(message) {
    return request('coc-app-toast', { message: String(message || '') }, 4000).catch(() => false);
  }

  function intent(action, data) {
    return request('coc-app-ipc-intent', {
      action: String(action || ''),
      data: data || {}
    }, 10000).then((response) => response && response.success !== false).catch(() => false);
  }

  function confirmAction(title, message, options) {
    const opts = options || {};
    if (window.parent === window) {
      return Promise.resolve(window.confirm(String(message || 'Continue?')));
    }
    return request('coc-app-confirm', {
      title: String(title || 'Confirm'),
      message: String(message || ''),
      confirmText: String(opts.confirmText || 'Continue'),
      cancelText: String(opts.cancelText || 'Cancel'),
      confirmDanger: opts.confirmDanger === true,
      dialogType: String(opts.type || 'warning')
    }, 60000).then((response) => !!(response && response.confirmed));
  }

  function xcRequest(payload) {
    // The server may retry one incomplete XC response. Keep the bridge timeout
    // above the host's request budget so the result is not discarded early.
    return request('coc-app-iptv-xc-request', payload, 110000);
  }

  function fileOpenDialog(options) {
    const opts = options || {};
    const payload = {
      recentApp: opts.recentApp || 'vellum-iptv',
      title: opts.title || 'Import M3U playlist',
      message: opts.message || '',
      accept: opts.accept || 'audio/x-mpegurl,application/vnd.apple.mpegurl,.m3u,.m3u8',
      loadContent: opts.loadContent !== false,
      maxTextBytes: opts.maxTextBytes || 8 * 1024 * 1024,
      allowFile: opts.allowFile !== false,
      allowHome: opts.allowHome !== false,
      allowServer: opts.allowServer === true
    };
    return request('coc-app-file-open', payload, 300000).then((response) => {
      if (response && response.success) return response;
      throw new Error(response && response.error || 'Open dialog failed');
    });
  }

  window.addEventListener('message', handleMessage);

  window.VellumIptvHostBridge = {
    request,
    storage,
    fileDialog: { open: fileOpenDialog },
    xc: { request: xcRequest },
    intent,
    confirm: confirmAction,
    setTitle,
    toast
  };
})();
