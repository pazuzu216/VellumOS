(function (root) {
    'use strict';

    if (!root || root.AudiobookPlaybackSource) return;

    function sourceUrl(media) {
        if (!media) return '';
        return String(
            media.currentSrc ||
            media.src ||
            (typeof media.getAttribute === 'function' && media.getAttribute('src')) ||
            ''
        ).trim();
    }

    function removeChildSources(media) {
        if (!media) return;
        while (media.firstChild && typeof media.removeChild === 'function') {
            media.removeChild(media.firstChild);
        }
    }

    function clear(media, reload) {
        if (!media) return '';
        removeChildSources(media);
        if (typeof media.removeAttribute === 'function') media.removeAttribute('src');
        else media.src = '';
        if (reload !== false && typeof media.load === 'function') media.load();
        return '';
    }

    function assign(media, url) {
        var normalized = String(url || '').trim();
        if (!media) throw new Error('Audio element is unavailable.');
        if (!normalized) throw new Error('Audio source URL is empty.');
        clear(media, false);
        media.src = normalized;
        if (typeof media.load === 'function') media.load();
        return normalized;
    }

    function linkedHomePath(vfsPath, identity, resolveMirrorPath) {
        var session = identity && identity.serverSession;
        var local = String(identity && identity.localUsername || '').trim().toLowerCase();
        var login = String(session && session.username || '').trim().toLowerCase();
        var parts = String(vfsPath || '').split('/');
        if (!session || session.loggedIn !== true || session.offline || !local || !login ||
            login === local || parts[0] !== 'home' || String(parts[1] || '').toLowerCase() !== local ||
            parts.length < 4 || typeof resolveMirrorPath !== 'function') return '';
        var mapped = String(resolveMirrorPath(vfsPath) || '');
        var prefix = '~' + login + '/';
        if (mapped.indexOf(prefix) !== 0) return '';
        var relative = mapped.slice(prefix.length);
        return relative && !relative.includes('\\') && relative.split('/').every(function (part) {
            return part && part !== '.' && part !== '..';
        }) ? relative : '';
    }

    root.AudiobookPlaybackSource = Object.freeze({
        version: '1.1.0',
        sourceUrl: sourceUrl,
        hasSource: function (media) { return !!sourceUrl(media); },
        assign: assign,
        clear: clear,
        linkedHomePath: linkedHomePath
    });
})(typeof self !== 'undefined' ? self : globalThis);
