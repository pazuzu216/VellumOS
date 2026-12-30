/**
 * dir-mirror.js
 *
 * Compatibility wrapper over mirror-mount-manager.
 * Keeps the old API surface, but mirrored roots now behave as cached mounts
 * instead of eager recursive push/pull copies.
 */
(function () {
    'use strict';

    function normalizePath(path) {
        if (!path || typeof path !== 'string') return '';
        var normalized = path.replace(/\\/g, '/').replace(/\/+/g, '/');
        if (normalized.charAt(0) === '/') normalized = normalized.substring(1);
        if (normalized.length > 0 && normalized.charAt(normalized.length - 1) === '/') {
            normalized = normalized.substring(0, normalized.length - 1);
        }
        return normalized;
    }

    function getManager() {
        return window.mirrorMountManager || null;
    }

    function getServerMirrorPath(vfsDir) {
        var manager = getManager();
        var dir = normalizePath(vfsDir);
        if (!manager || typeof manager.getServerMirrorPath !== 'function') {
            return dir ? ('appdata/coc/mirror/d/' + dir) : '';
        }
        return manager.getServerMirrorPath(dir);
    }

    function enableMirror(vfsDir, options) {
        var manager = getManager();
        var dir = normalizePath(vfsDir);
        if (!manager || typeof manager.registerRoot !== 'function') {
            return Promise.reject(new Error('Mirror mount manager not available'));
        }
        return manager.registerRoot(dir, options || {}).then(function () {
            return true;
        });
    }

    function disableMirror(vfsDir) {
        var manager = getManager();
        var dir = normalizePath(vfsDir);
        if (!manager || typeof manager.unregisterRoot !== 'function') {
            return Promise.reject(new Error('Mirror mount manager not available'));
        }
        return manager.unregisterRoot(dir);
    }

    function pullMirror(vfsDir) {
        var manager = getManager();
        var dir = normalizePath(vfsDir);
        if (!manager || typeof manager.refreshManifest !== 'function') {
            return Promise.reject(new Error('Mirror mount manager not available'));
        }
        return manager.refreshManifest(dir, {
            hydratePinned: true,
            reason: 'dir-mirror.pull'
        });
    }

    function pushMirror(vfsDir, options) {
        var manager = getManager();
        var dir = normalizePath(vfsDir);
        if (!manager || typeof manager.flushDirty !== 'function') {
            return Promise.reject(new Error('Mirror mount manager not available'));
        }
        return manager.flushDirty(dir, Object.assign({}, options || {}, {
            reason: 'dir-mirror.push'
        }));
    }

    function listMirroredDirs() {
        var manager = getManager();
        if (!manager || typeof manager.listRoots !== 'function') return Promise.resolve([]);
        return manager.listRoots().then(function (entries) {
            return (entries || []).map(function (entry) {
                return {
                    path: normalizePath(entry && entry.path),
                    config: entry && entry.config ? entry.config : null
                };
            });
        });
    }

    function getMirrorDiagnostics(vfsDir) {
        var manager = getManager();
        var dir = normalizePath(vfsDir);
        if (!manager || typeof manager.getRootStatus !== 'function') {
            return Promise.resolve({
                path: dir,
                displayPath: dir,
                enabled: false,
                queueStats: { pending: 0, syncing: 0, failed: 0 },
                conflictCount: 0,
                conflictFiles: [],
                fileCount: 0
            });
        }
        return manager.getRootStatus(dir);
    }

    function getMirrorDebugDiagnostics(vfsDir) {
        var manager = getManager();
        var dir = normalizePath(vfsDir);
        if (!manager || typeof manager.getRootDebugStatus !== 'function') {
            return getMirrorDiagnostics(dir);
        }
        return manager.getRootDebugStatus(dir);
    }

    function listMirrorDiagnostics() {
        var manager = getManager();
        if (!manager || typeof manager.listRootStatuses !== 'function') return Promise.resolve([]);
        return manager.listRootStatuses();
    }

    function findMirroredDirForPath(path) {
        var manager = getManager();
        var normalized = normalizePath(path);
        if (!manager || typeof manager.findRootForPath !== 'function') return Promise.resolve(null);
        return manager.findRootForPath(normalized);
    }

    window.dirMirror = {
        enableMirror: enableMirror,
        disableMirror: disableMirror,
        pushMirror: pushMirror,
        pullMirror: pullMirror,
        listMirroredDirs: listMirroredDirs,
        getMirrorDiagnostics: getMirrorDiagnostics,
        getMirrorDebugDiagnostics: getMirrorDebugDiagnostics,
        listMirrorDiagnostics: listMirrorDiagnostics,
        findMirroredDirForPath: findMirroredDirForPath,
        getServerMirrorPath: getServerMirrorPath
    };
})();
