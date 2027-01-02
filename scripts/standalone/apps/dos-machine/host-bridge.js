(function (root) {
  'use strict';

  function normalizeBase64Payload(base64Text) {
    var text = String(base64Text == null ? '' : base64Text).trim();
    var commaIndex = text.indexOf(',');
    if (/^data:/i.test(text) && commaIndex !== -1) {
      text = text.slice(commaIndex + 1);
    }
    text = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    while (text.length && (text.length % 4) !== 0) {
      text += '=';
    }
    return text;
  }

  function decodeBase64ToBytes(base64Text) {
    var normalized = normalizeBase64Payload(base64Text);
    var raw;
    try {
      raw = atob(normalized);
    } catch (err) {
      throw new Error('Invalid binary payload received from file dialog.');
    }
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i += 1) {
      bytes[i] = raw.charCodeAt(i);
    }
    return bytes;
  }

  function encodeBytesToBase64(bytes) {
    var chunk = 0x8000;
    var binary = '';
    for (var offset = 0; offset < bytes.length; offset += chunk) {
      var slice = bytes.subarray(offset, Math.min(offset + chunk, bytes.length));
      binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary);
  }

  function normalizePath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
  }

  function normalizeStorageSource(source) {
    var text = String(source || '').trim().toLowerCase();
    if (text === 'vfs' || text === 'home' || text === 'main') return 'home';
    if (text === 'server' || text === 'remote') return 'server';
    return '';
  }

  function normalizeStorageRefPayload(ref) {
    var input = ref || {};
    var source = normalizeStorageSource(input.source || input.backend);
    return {
      source: source,
      backendPath: String(input.backendPath || input.path || '').trim(),
      canonicalPath: String(input.canonicalPath || '').trim(),
      displayPath: String(input.displayPath || '').trim()
    };
  }

  var sdk = typeof root.CocAppSDK === 'function' ? new root.CocAppSDK() : null;

  var host = {
    sdk: sdk,
    storage: {
      get: function (key) {
        return sdk.storage.get(key);
      },
      set: function (key, value) {
        return sdk.storage.set(key, value);
      }
    },
    window: {
      setTitle: function (title) {
        return sdk.window.setTitle(title);
      },
      close: function () {
        return sdk.window.close();
      }
    },
    notify: function (title, body, type) {
      if (sdk.notifications && typeof sdk.notifications.send === 'function') {
        return sdk.notifications.send(title, body, type || 'info').catch(function () {});
      }
      return Promise.resolve();
    },
    fileDialog: {
      pickStorageDirectory: function (options) {
        var o = options || {};
        return sdk._send('coc-app-pick-storage-directory', {
          backend: o.backend || '',
          recentApp: o.recentApp || 'dos-machine',
          title: o.title || 'Choose Storage Folder',
          message: o.message || 'Choose a Main or Remote folder.',
          directory: true,
          multiple: false,
          pickLocalFiles: false,
          kindLabel: o.kindLabel || 'Storage Folder',
          allowHome: o.allowHome !== false,
          allowServer: o.allowServer !== false
        }, 300000);
      },
      pickHomeDirectory: function (options) {
        var o = options || {};
        if (!sdk.fileDialog || typeof sdk.fileDialog.pickDirectory !== 'function') {
          return Promise.reject(new Error('Directory picker is not available.'));
        }
        return sdk.fileDialog.pickDirectory({
          backend: 'vfs',
          recentApp: o.recentApp || 'dos-machine',
          title: o.title || 'Choose Home Folder',
          message: o.message || 'Choose a Home folder to mirror into DOS.',
          pickLocalFiles: false,
          kindLabel: o.kindLabel || 'Home Folder'
        });
      },
      saveText: function (content, defaultFilename, options) {
        var o = options || {};
        if (!sdk.fileDialog || typeof sdk.fileDialog.save !== 'function') {
          return Promise.reject(new Error('Save dialog is not available.'));
        }
        return sdk.fileDialog.save(String(content || ''), defaultFilename || 'dos-machine-profile.json', {
          recentApp: o.recentApp || 'dos-machine',
          title: o.title || 'Save DOS Machine Profile',
          message: o.message || 'Choose where to save the DOS machine profile.',
          rawText: true,
          mimeType: o.mimeType || 'application/json',
          allowFile: o.allowFile !== false,
          allowHome: o.allowHome !== false,
          allowServer: o.allowServer !== false,
          allowDownload: o.allowDownload !== false
        });
      },
      openText: function (options) {
        var o = options || {};
        if (!sdk.fileDialog || typeof sdk.fileDialog.open !== 'function') {
          return Promise.reject(new Error('Open dialog is not available.'));
        }
        return sdk.fileDialog.open({
          recentApp: o.recentApp || 'dos-machine',
          title: o.title || 'Open DOS Machine Profile',
          message: o.message || 'Choose a DOS machine profile JSON file to load.',
          accept: o.accept || '.json,application/json',
          binary: false,
          allowFile: o.allowFile !== false,
          allowHome: o.allowHome !== false,
          allowServer: o.allowServer !== false
        });
      },
      openBinary: function (options) {
        var o = options || {};
        if (!sdk.fileDialog || typeof sdk.fileDialog.open !== 'function') {
          return Promise.reject(new Error('Open dialog is not available.'));
        }
        return sdk.fileDialog.open({
          recentApp: o.recentApp || 'dos-machine',
          title: o.title || 'Open File',
          message: o.message || 'Choose a file to open.',
          accept: o.accept || '',
          binary: true,
          multiple: !!o.multiple,
          allowFile: o.allowFile !== false,
          allowHome: o.allowHome !== false,
          allowServer: o.allowServer !== false
        });
      }
    },
    storageFs: Object.fromEntries(['list','mkdir','readBytes','writeBytes','delete','getSource'].map(method=>[
      method,async (ref,...args)=>{
        const selection=normalizeStorageRefPayload(ref);
        const path=selection.canonicalPath || selection.backendPath;
        if(selection.source!=='home'||!path||path.startsWith('server:'))throw Error('Choose a local Home folder.');
        return host.vfs[method](path,...args);
      }
    ])),
    vfs: {
      list: function (canonicalPath) {
        return sdk._send('coc-app-vfs-list', { canonicalPath: canonicalPath }, 300000).then(function (resp) {
          if (!resp.success) throw new Error(resp.error || 'VFS list failed');
          return Array.isArray(resp.entries) ? resp.entries : [];
        });
      },
      getSource: function (canonicalPath) {
        return sdk._send('coc-app-vfs-getSource', { path: canonicalPath }, 300000).then(function (resp) {
          if (!resp.success) throw new Error(resp.error || 'VFS source lookup failed');
          return resp.source || null;
        });
      },
      mkdir: function (canonicalPath) {
        return sdk._send('coc-app-vfs-mkdir', { canonicalPath: canonicalPath }, 300000).then(function (resp) {
          if (!resp.success) throw new Error(resp.error || 'VFS mkdir failed');
          return resp;
        });
      },
      delete: function (canonicalPath) {
        return sdk._send('coc-app-vfs-delete', { canonicalPath: canonicalPath }, 300000).then(function (resp) {
          if (!resp.success) throw new Error(resp.error || 'VFS delete failed');
          return resp;
        });
      },
      readBytes: function (canonicalPath) {
        return sdk._send('coc-app-vfs-read', { canonicalPath: canonicalPath }, 300000).then(function (resp) {
          if (!resp.success) throw new Error(resp.error || 'VFS read failed');
          return {
            path: resp.canonicalPath || canonicalPath,
            metadata: resp.metadata || null,
            bytes: decodeBase64ToBytes(resp.content || '')
          };
        });
      },
      writeBytes: function (canonicalPath, bytes, mimeType) {
        return sdk._send('coc-app-vfs-write', {
          canonicalPath: canonicalPath,
          content: encodeBytesToBase64(bytes),
          encoding: 'base64',
          mimeType: mimeType || 'application/octet-stream'
        }, 300000).then(function (resp) {
          if (!resp.success) throw new Error(resp.error || 'VFS write failed');
          return resp;
        });
      }
    },
    util: {
      normalizePath: normalizePath,
      normalizeBase64Payload: normalizeBase64Payload,
      decodeBase64ToBytes: decodeBase64ToBytes,
      encodeBytesToBase64: encodeBytesToBase64
    }
  };

  root.DosMachineHost = host;
})(window);
