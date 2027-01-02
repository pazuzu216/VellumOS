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
    if (!normalized) return new Uint8Array(0);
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
    var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    var chunk = 0x8000;
    var binary = '';
    for (var offset = 0; offset < data.length; offset += chunk) {
      var slice = data.subarray(offset, Math.min(offset + chunk, data.length));
      binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary);
  }

  function normalizePath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
  }

  function bytesToBlob(bytes, mimeType) {
    if (bytes instanceof Blob) return bytes;
    if (bytes instanceof Uint8Array) return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
    if (bytes instanceof ArrayBuffer) return new Blob([new Uint8Array(bytes)], { type: mimeType || 'application/octet-stream' });
    return new Blob([new Uint8Array(0)], { type: mimeType || 'application/octet-stream' });
  }

  function downloadBlob(blob, filename) {
    return new Promise(function (resolve, reject) {
      try {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename || 'dragon32.bin';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () {
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
          resolve({ saved: true, destination: 'download', filename: filename || 'dragon32.bin' });
        }, 50);
      } catch (err) {
        reject(err);
      }
    });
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
      },
      remove: function (key) {
        if (sdk.storage && typeof sdk.storage.remove === 'function') {
          return sdk.storage.remove(key);
        }
        return Promise.resolve(true);
      }
    },
    window: {
      setTitle: function (title) {
        return sdk.window.setTitle(title);
      },
      resize: function (width, height) {
        if (sdk.window && typeof sdk.window.resize === 'function') {
          return sdk.window.resize(width, height);
        }
        return Promise.resolve();
      },
      close: function () {
        return sdk.window.close();
      }
    },
    fileDialog: {
      openBinary: function (options) {
        var o = options || {};
        if (!sdk.fileDialog || typeof sdk.fileDialog.open !== 'function') {
          return Promise.reject(new Error('Open dialog is not available.'));
        }
        return sdk.fileDialog.open({
          recentApp: o.recentApp || 'dragon-32',
          title: o.title || 'Open File',
          message: o.message || 'Choose a file to open.',
          accept: o.accept || '',
          binary: true,
          allowFile: !Object.prototype.hasOwnProperty.call(o, 'allowFile') || !!o.allowFile,
          allowHome: !Object.prototype.hasOwnProperty.call(o, 'allowHome') || !!o.allowHome,
          allowServer: !Object.prototype.hasOwnProperty.call(o, 'allowServer') || !!o.allowServer
        });
      },
      saveBinary: function (bytes, defaultFilename, options) {
        var o = options || {};
        var blob = bytesToBlob(bytes, o.mimeType || 'application/octet-stream');
        if (root.parent && root.parent !== root && typeof root.parent.showStorageDialog === 'function') {
          return root.parent.showStorageDialog({
            mode: 'save',
            title: o.title || 'Save Snapshot',
            message: o.message || 'Choose where to save the snapshot.',
            defaultFilename: defaultFilename || 'dragon32.sna',
            content: blob,
            rawBinary: true,
            noCompress: true,
            mimeType: o.mimeType || 'application/octet-stream',
            recentApp: o.recentApp || 'dragon-32',
            allowDownload: !Object.prototype.hasOwnProperty.call(o, 'allowDownload') || !!o.allowDownload,
            allowHome: !Object.prototype.hasOwnProperty.call(o, 'allowHome') || !!o.allowHome,
            allowServer: !Object.prototype.hasOwnProperty.call(o, 'allowServer') || !!o.allowServer
          });
        }
        return downloadBlob(blob, defaultFilename || 'dragon32.sna');
      }
    },
    vfs: {
      list: function (canonicalPath) {
        return sdk._send('coc-app-vfs-list', { canonicalPath: canonicalPath }, 300000).then(function (resp) {
          if (!resp.success) throw new Error(resp.error || 'VFS list failed');
          return Array.isArray(resp.entries) ? resp.entries : [];
        });
      },
      mkdir: function (canonicalPath) {
        return sdk._send('coc-app-vfs-mkdir', { canonicalPath: canonicalPath }, 300000).then(function (resp) {
          if (!resp.success) throw new Error(resp.error || 'VFS mkdir failed');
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
      },
      ensureDirectoryTree: function (canonicalPath) {
        var clean = normalizePath(canonicalPath).replace(/\/$/, '');
        var match = clean.match(/^([a-z]+:\/)(.*)$/i);
        if (!match) return Promise.resolve();
        var rootPart = match[1];
        var remainder = match[2];
        if (!remainder) return Promise.resolve();
        var parts = remainder.split('/').filter(Boolean);
        var chain = Promise.resolve();
        var current = rootPart.replace(/\/$/, '');
        parts.forEach(function (part) {
          current += '/' + part;
          chain = chain.then(function () {
            return host.vfs.mkdir(current).catch(function () {
              return true;
            });
          });
        });
        return chain;
      }
    },
    util: {
      normalizePath: normalizePath,
      normalizeBase64Payload: normalizeBase64Payload,
      decodeBase64ToBytes: decodeBase64ToBytes,
      encodeBytesToBase64: encodeBytesToBase64
    }
  };

  root.Dragon32Host = host;
})(window);
