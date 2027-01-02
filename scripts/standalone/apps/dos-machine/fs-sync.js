(function (root) {
  'use strict';

  var host = root.DosMachineHost;
  var LARGE_HOME_STREAM_THRESHOLD_BYTES = 64 * 1024 * 1024;

  function canonicalJoin(base, child) {
    var cleanBase = String(base || '').replace(/\/$/, '');
    var cleanChild = String(child || '').replace(/^\/+/, '');
    return cleanChild ? (cleanBase + '/' + cleanChild) : cleanBase;
  }

  function toArray(value) {
    return value instanceof Uint8Array ? value : new Uint8Array(value || 0);
  }

  function normalizeBundlePath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  }

  function dedupePaths(paths) {
    var seen = Object.create(null);
    return (Array.isArray(paths) ? paths : []).map(function (path) {
      return normalizeBundlePath(path);
    }).filter(function (path) {
      if (!path || seen[path]) return false;
      seen[path] = true;
      return true;
    }).sort(function (a, b) {
      return a.length - b.length || a.localeCompare(b);
    });
  }

  function flattenDosTree(node, prefix, output) {
    if (!node) return output;
    var nodeName = String(node.name || '');
    if (!prefix && (nodeName === '.' || nodeName === '/')) {
      nodeName = '';
    }
    var currentPath = prefix ? (prefix + '/' + nodeName) : nodeName;
    var isDir = Array.isArray(node.nodes);
    if (isDir) {
      if (currentPath) output.dirs.push(currentPath);
      for (var i = 0; i < node.nodes.length; i += 1) {
        flattenDosTree(node.nodes[i], currentPath, output);
      }
    } else {
      if (currentPath) output.files.push(currentPath);
    }
    return output;
  }

  function normalizeStorageSelection(selection) {
    var input = selection || {};
    var source = String(input.source || '').trim().toLowerCase();
    if (source === 'vfs') source = 'home';
    return {
      source: source === 'server' ? 'server' : 'home',
      backendPath: String(input.backendPath || '').trim(),
      canonicalPath: String(input.canonicalPath || '').trim(),
      displayPath: String(input.displayPath || input.canonicalPath || input.backendPath || '').trim()
    };
  }

  function buildChildSelection(rootSelection, childPath) {
    var base = normalizeStorageSelection(rootSelection);
    var nextBackendPath = String(childPath || '').trim();
    var nextCanonicalPath = '';
    if (base.source === 'home' && base.canonicalPath) {
      var relativeCanonical = '';
      if (nextBackendPath && base.backendPath && nextBackendPath.indexOf(base.backendPath) === 0) {
        relativeCanonical = nextBackendPath.slice(base.backendPath.length).replace(/^\/+/, '');
      } else if (!/^home\//i.test(nextBackendPath)) {
        relativeCanonical = normalizeBundlePath(nextBackendPath);
      }
      if (relativeCanonical) {
        nextCanonicalPath = String(base.canonicalPath || '').replace(/\/+$/, '');
        nextCanonicalPath += '/' + relativeCanonical;
      }
    }
    return {
      source: base.source,
      backendPath: nextBackendPath,
      canonicalPath: nextCanonicalPath,
      displayPath: nextCanonicalPath || nextBackendPath
    };
  }

  function describeSelection(selection) {
    var ref = normalizeStorageSelection(selection);
    if (ref.displayPath) return ref.displayPath;
    if (ref.canonicalPath) return ref.canonicalPath;
    if (ref.source === 'server') return 'server:/' + ref.backendPath;
    return ref.backendPath;
  }

  function listStorageTree(rootSelection, relativePrefix) {
    var selection = normalizeStorageSelection(rootSelection);
    var relative = relativePrefix || '';
    return host.storageFs.list(selection).then(function (entries) {
      var files = [];
      var dirs = [];
      var chain = Promise.resolve();

      entries.forEach(function (entry) {
        var entryName = String((entry && entry.name) || '').replace(/\/$/, '');
        if (!entryName) return;
        var nextRelative = relative ? (relative + '/' + entryName) : entryName;
        var entryPath = String((entry && (entry.backendPath || entry.path || entry.canonicalPath)) || '').trim();
        if (entry.isDir) {
          dirs.push(nextRelative);
          chain = chain.then(function () {
            return listStorageTree(buildChildSelection(selection, entryPath), nextRelative).then(function (nested) {
              files = files.concat(nested.files);
              dirs = dirs.concat(nested.dirs);
            });
          });
        } else {
          files.push({
            relativePath: nextRelative,
            source: selection.source,
            backendPath: entryPath,
            canonicalPath: entry.canonicalPath || '',
            size: entry.size || 0
          });
        }
      });

      return chain.then(function () {
        return { files: files, dirs: dirs };
      });
    });
  }

  function ensureStorageDirs(rootSelection, dirs) {
    var selection = normalizeStorageSelection(rootSelection);
    var chain = Promise.resolve();
    dirs.sort(function (a, b) { return a.length - b.length; }).forEach(function (dir) {
      chain = chain.then(function () {
        return host.storageFs.mkdir(buildChildSelection(selection, canonicalJoin(selection.backendPath, dir))).catch(function () {});
      });
    });
    return chain;
  }

  function buildInitFsFromStorage(sourceSelection, options) {
    var opts = options || {};
    var targetRoot = normalizeBundlePath(opts.targetRoot || '');
    var selection = normalizeStorageSelection(sourceSelection);
    var summaryLabel = opts.summaryLabel || describeSelection(selection);
    var streamLargeFiles = opts.streamLargeFiles === true;
    return listStorageTree(selection, '').then(function (tree) {
      var chain = Promise.resolve();
      var initFs = [];
      var initDirs = [];
      var deferredFs = [];

      if (targetRoot) initDirs.push(targetRoot);
      tree.dirs.forEach(function (relativeDir) {
        var dirPath = relativeDir;
        if (targetRoot) dirPath = targetRoot + '/' + dirPath;
        if (dirPath) initDirs.push(dirPath);
      });

      tree.files.forEach(function (fileEntry) {
        chain = chain.then(function () {
          var path = fileEntry.relativePath;
          if (targetRoot) path = targetRoot + '/' + path;

          if (
            streamLargeFiles &&
            Number(fileEntry.size || 0) > LARGE_HOME_STREAM_THRESHOLD_BYTES &&
            host.storageFs &&
            typeof host.storageFs.getSource === 'function'
          ) {
            return host.storageFs.getSource({
              source: fileEntry.source,
              backendPath: fileEntry.backendPath,
              canonicalPath: fileEntry.canonicalPath
            }).then(function (source) {
              if (source && source.url) {
                deferredFs.push({
                  path: path,
                  sourceUrl: String(source.url || ''),
                  canonicalPath: fileEntry.canonicalPath || '',
                  backendPath: fileEntry.backendPath || '',
                  source: fileEntry.source || selection.source,
                  size: Number(fileEntry.size || 0) || 0,
                  mimeType: String((source.metadata && source.metadata.mimeType) || '')
                });
                return;
              }
              return host.storageFs.readBytes({
                source: fileEntry.source,
                backendPath: fileEntry.backendPath,
                canonicalPath: fileEntry.canonicalPath
              }).then(function (result) {
                initFs.push({
                  path: path,
                  contents: result.bytes
                });
              });
            });
          }

          return host.storageFs.readBytes({
            source: fileEntry.source,
            backendPath: fileEntry.backendPath,
            canonicalPath: fileEntry.canonicalPath
          }).then(function (result) {
            initFs.push({
              path: path,
              contents: result.bytes
            });
          });
        });
      });

      return chain.then(function () {
        var deferredCount = deferredFs.length;
        return {
          initFs: initFs,
          initDirs: dedupePaths(initDirs),
          deferredFs: deferredFs,
          summary: tree.files.length + ' file(s) prepared from ' + summaryLabel + (deferredCount ? (' (' + deferredCount + ' streamed after boot)') : ''),
          fileCount: tree.files.length,
          totalBytes: tree.files.reduce(function (sum, item) { return sum + (item.size || 0); }, 0),
          deferredCount: deferredCount
        };
      });
    });
  }

  function syncDosSharedToStorage(ci, sharedSelection) {
    if (!ci) return Promise.reject(new Error('DOS runtime is not ready.'));
    var selection = normalizeStorageSelection(sharedSelection);
    return Promise.all([
      ci.fsTree(),
      listStorageTree(selection, '')
    ]).then(function (results) {
      var dosTree = results[0];
      var currentHomeTree = results[1];
      var flattened = flattenDosTree(dosTree, '', { files: [], dirs: [] });
      var sharedFiles = flattened.files.filter(function (filePath) {
        return filePath === 'SHARED' || filePath.indexOf('SHARED/') === 0;
      }).map(function (filePath) {
        return filePath.replace(/^SHARED\/?/, '');
      }).filter(Boolean);
      var sharedDirs = flattened.dirs.filter(function (dirPath) {
        return dirPath === 'SHARED' || dirPath.indexOf('SHARED/') === 0;
      }).map(function (dirPath) {
        return dirPath.replace(/^SHARED\/?/, '');
      }).filter(Boolean);

      var chain = ensureStorageDirs(selection, sharedDirs);
      sharedFiles.forEach(function (relativePath) {
        chain = chain.then(function () {
          return ci.fsReadFile('SHARED/' + relativePath).then(function (bytes) {
            return host.storageFs.writeBytes(buildChildSelection(selection, canonicalJoin(selection.backendPath, relativePath)), toArray(bytes));
          });
        });
      });

      chain = chain.then(function () {
        var dosFileSet = {};
        sharedFiles.forEach(function (relativePath) { dosFileSet[relativePath] = true; });
        var deleteChain = Promise.resolve();
        currentHomeTree.files.forEach(function (fileEntry) {
          if (!dosFileSet[fileEntry.relativePath]) {
            deleteChain = deleteChain.then(function () {
              return host.storageFs.delete({
                source: fileEntry.source || selection.source,
                backendPath: fileEntry.backendPath,
                canonicalPath: fileEntry.canonicalPath
              }).catch(function () {});
            });
          }
        });
        return deleteChain;
      });

      return chain.then(function () {
        return {
          summary: sharedFiles.length + ' file(s) synced to ' + describeSelection(selection),
          fileCount: sharedFiles.length
        };
      });
    });
  }

  root.DosMachineFsSync = {
    buildInitFsFromHome: buildInitFsFromStorage,
    buildInitFsFromStorage: buildInitFsFromStorage,
    syncDosSharedToHome: syncDosSharedToStorage,
    syncDosSharedToStorage: syncDosSharedToStorage
  };
})(window);
