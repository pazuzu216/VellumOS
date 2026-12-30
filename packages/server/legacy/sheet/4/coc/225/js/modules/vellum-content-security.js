(function (global) {
    'use strict';

    if (global.VellumContentSecurity) return;

    var VERSION = '1.0.1';
    var DEFAULT_MAX_FILES = 4096;
    var DEFAULT_MAX_FILE_BYTES = 256 * 1024 * 1024;
    var DEFAULT_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
    var WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
    var ACTIVE_MIME_TYPES = {
        'text/html': true,
        'application/xhtml+xml': true,
        'image/svg+xml': true,
        'application/javascript': true,
        'text/javascript': true,
        'application/ecmascript': true,
        'text/ecmascript': true
    };
    var EXTENSION_MIME_TYPES = {
        html: 'text/html',
        htm: 'text/html',
        css: 'text/css',
        js: 'application/javascript',
        mjs: 'application/javascript',
        cjs: 'application/javascript',
        json: 'application/json',
        txt: 'text/plain',
        md: 'text/markdown',
        csv: 'text/csv',
        xml: 'application/xml',
        svg: 'image/svg+xml',
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
        avif: 'image/avif',
        ico: 'image/x-icon',
        zip: 'application/zip',
        pdf: 'application/pdf',
        mp3: 'audio/mpeg',
        wav: 'audio/wav',
        ogg: 'audio/ogg',
        m4a: 'audio/mp4',
        mp4: 'video/mp4',
        webm: 'video/webm',
        woff: 'font/woff',
        woff2: 'font/woff2',
        ttf: 'font/ttf',
        wasm: 'application/wasm'
    };

    function securityError(code, message) {
        var error = new Error(message);
        error.name = 'VellumContentSecurityError';
        error.code = code;
        return error;
    }

    function normalizeUnicode(value) {
        var text = String(value === null || value === undefined ? '' : value);
        try {
            return typeof text.normalize === 'function' ? text.normalize('NFKC') : text;
        } catch (e) {
            return text;
        }
    }

    function decodePath(value) {
        var current = normalizeUnicode(value).trim();
        for (var i = 0; i < 12; i += 1) {
            var decoded;
            try {
                decoded = decodeURIComponent(current);
            } catch (error) {
                throw securityError('CONTENT_PATH_ENCODING_INVALID', 'The content path has invalid percent encoding.');
            }
            if (decoded === current) break;
            current = normalizeUnicode(decoded);
            if (i === 11) {
                throw securityError(
                    'CONTENT_PATH_ENCODING_DEPTH',
                    'The content path has excessive nested percent encoding.'
                );
            }
        }
        return current;
    }

    function requireRelativePath(value, options) {
        var opts = options || {};
        var raw = decodePath(value);
        var maxLength = Math.max(32, Number(opts.maxLength) || 512);
        var maxSegmentLength = Math.max(16, Number(opts.maxSegmentLength) || 128);
        var maxDepth = Math.max(1, Number(opts.maxDepth) || 32);
        if (!raw) throw securityError('CONTENT_PATH_REQUIRED', 'The content path is empty.');
        if (raw.length > maxLength) throw securityError('CONTENT_PATH_TOO_LONG', 'The content path is too long.');
        if (/[\u0000-\u001f\u007f]/.test(raw)) {
            throw securityError('CONTENT_PATH_CONTROL_CHARACTER', 'The content path contains a control character.');
        }
        if (raw.indexOf('\\') !== -1) {
            throw securityError('CONTENT_PATH_BACKSLASH', 'Backslashes are not allowed in content paths.');
        }
        if (
            raw.charAt(0) === '/' ||
            raw.indexOf('//') === 0 ||
            /^[a-z]:/i.test(raw) ||
            /^[a-z][a-z0-9+.-]*:/i.test(raw)
        ) {
            throw securityError('CONTENT_PATH_ABSOLUTE', 'Absolute content paths are not allowed.');
        }
        if (/[?#]/.test(raw)) {
            throw securityError('CONTENT_PATH_URL_COMPONENT', 'Query strings and fragments are not allowed in content paths.');
        }

        var parts = raw.split('/');
        if (parts.length > maxDepth) throw securityError('CONTENT_PATH_TOO_DEEP', 'The content path is too deep.');
        for (var i = 0; i < parts.length; i += 1) {
            var part = parts[i];
            if (!part || part === '.' || part === '..') {
                throw securityError('CONTENT_PATH_TRAVERSAL', 'Dot segments and empty path segments are not allowed.');
            }
            if (part.length > maxSegmentLength) {
                throw securityError('CONTENT_PATH_SEGMENT_TOO_LONG', 'A content path segment is too long.');
            }
            if (/[<>:"|?*]/.test(part)) {
                throw securityError('CONTENT_PATH_RESERVED_CHARACTER', 'The content path contains a reserved character.');
            }
            if (/[. ]$/.test(part) || WINDOWS_RESERVED_NAME.test(part)) {
                throw securityError('CONTENT_PATH_RESERVED_NAME', 'The content path contains a reserved file name.');
            }
        }
        return parts.join('/');
    }

    function contentSize(entry) {
        if (!entry) return 0;
        if (isFinite(Number(entry.size)) && Number(entry.size) >= 0) return Number(entry.size);
        var data = entry.data;
        if (typeof data === 'string') return data.length;
        if (data && isFinite(Number(data.byteLength))) return Number(data.byteLength);
        if (data && isFinite(Number(data.size))) return Number(data.size);
        return 0;
    }

    function validateArchiveEntries(entriesInput, options) {
        var opts = options || {};
        var entries = Array.isArray(entriesInput) ? entriesInput : [];
        var maxFiles = Math.max(1, Number(opts.maxFiles) || DEFAULT_MAX_FILES);
        var maxFileBytes = Math.max(1, Number(opts.maxFileBytes) || DEFAULT_MAX_FILE_BYTES);
        var maxTotalBytes = Math.max(maxFileBytes, Number(opts.maxTotalBytes) || DEFAULT_MAX_TOTAL_BYTES);
        if (entries.length > maxFiles) {
            throw securityError('ARCHIVE_FILE_COUNT_EXCEEDED', 'The archive contains too many entries.');
        }

        var seen = Object.create(null);
        var totalBytes = 0;
        return entries.map(function (entry) {
            var source = entry && typeof entry === 'object' ? entry : { name: entry };
            var type = String(source.type || source.typeflag || '').toLowerCase();
            if (
                source.symlink ||
                source.linkname ||
                type === 'symlink' ||
                type === 'link' ||
                type === '1' ||
                type === '2'
            ) {
                throw securityError('ARCHIVE_LINK_FORBIDDEN', 'Archive links are not allowed.');
            }
            var normalizedPath = requireRelativePath(source.name);
            var duplicateKey = normalizedPath.toLowerCase();
            if (seen[duplicateKey]) {
                throw securityError('ARCHIVE_DUPLICATE_PATH', 'The archive contains duplicate paths: ' + normalizedPath);
            }
            seen[duplicateKey] = true;
            var size = contentSize(source);
            if (size > maxFileBytes) {
                throw securityError('ARCHIVE_FILE_TOO_LARGE', 'An archive entry exceeds the per-file size limit: ' + normalizedPath);
            }
            totalBytes += size;
            if (totalBytes > maxTotalBytes) {
                throw securityError('ARCHIVE_TOTAL_TOO_LARGE', 'The archive exceeds the total extraction size limit.');
            }
            return Object.assign({}, source, {
                name: normalizedPath,
                size: size
            });
        });
    }

    function validatePackageFiles(filesInput, options) {
        return validateArchiveEntries(
            (Array.isArray(filesInput) ? filesInput : []).map(function (name) {
                return { name: name, size: 0 };
            }),
            Object.assign({ maxFileBytes: 1, maxTotalBytes: DEFAULT_MAX_FILES }, options || {})
        ).map(function (entry) {
            return entry.name;
        });
    }

    function resolveHttpUrl(value, baseUrl, options) {
        var opts = options || {};
        var raw = normalizeUnicode(value).trim();
        if (!raw) {
            if (opts.optional) return '';
            throw securityError('CONTENT_URL_REQUIRED', 'The content URL is empty.');
        }
        if (raw.length > 4096 || /[\u0000-\u001f\u007f]/.test(raw)) {
            throw securityError('CONTENT_URL_INVALID', 'The content URL is invalid.');
        }
        var parsed;
        try {
            parsed = new URL(raw, baseUrl || (global.location && global.location.href) || 'http://vellum.invalid/');
        } catch (error) {
            throw securityError('CONTENT_URL_INVALID', 'The content URL cannot be parsed.');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw securityError('CONTENT_URL_PROTOCOL', 'Only HTTP and HTTPS content URLs are allowed.');
        }
        if (parsed.username || parsed.password) {
            throw securityError('CONTENT_URL_CREDENTIALS', 'Credentials are not allowed in content URLs.');
        }
        return parsed.toString();
    }

    function resolveIconUrl(value, baseUrl) {
        var raw = normalizeUnicode(value).trim();
        if (!raw) return '';
        if (/^data:/i.test(raw)) {
            if (
                raw.length > 2 * 1024 * 1024 ||
                !/^data:image\/(?:png|jpeg|gif|webp|avif|x-icon);base64,[a-z0-9+/=\s]+$/i.test(raw)
            ) {
                throw securityError('CONTENT_ICON_DATA_INVALID', 'Only raster data-image icons are allowed.');
            }
            return raw;
        }
        return resolveHttpUrl(raw, baseUrl);
    }

    function resolveManifestResourceUrl(value, manifestUrl) {
        var raw = normalizeUnicode(value).trim();
        var locationHref = global.location && global.location.href;
        var resolvedManifestUrl = manifestUrl
            ? resolveHttpUrl(manifestUrl, locationHref)
            : locationHref;
        var resourceBaseUrl = resolvedManifestUrl;

        // Older bundled VellumOS manifests use paths such as
        // "test-apps/foo/index.html" relative to the desktop root. Applying
        // standard manifest-relative resolution would duplicate the directory
        // as "test-apps/test-apps". Keep this compatibility only for
        // same-origin manifests below the current VellumOS root.
        if (
            raw &&
            !/^[a-z][a-z0-9+.-]*:/i.test(raw) &&
            raw.charAt(0) !== '/' &&
            raw.indexOf('./') !== 0 &&
            raw.indexOf('../') !== 0 &&
            locationHref &&
            resolvedManifestUrl
        ) {
            try {
                var desktopRoot = new URL('./', locationHref);
                var manifest = new URL(resolvedManifestUrl, locationHref);
                var manifestDirectory = new URL('./', manifest.href);
                var directorySegments = manifestDirectory.pathname.split('/').filter(Boolean);
                var firstResourceSegment = raw.split(/[/?#]/)[0];
                var manifestDirectorySegment = directorySegments[directorySegments.length - 1] || '';
                if (
                    manifest.origin === desktopRoot.origin &&
                    manifest.pathname.indexOf(desktopRoot.pathname) === 0 &&
                    firstResourceSegment &&
                    firstResourceSegment === manifestDirectorySegment
                ) {
                    resourceBaseUrl = desktopRoot.href;
                }
            } catch (eCompatibility) {
                // Fall through to normal manifest-relative URL validation.
            }
        }
        return resolveHttpUrl(raw, resourceBaseUrl);
    }

    function normalizeMimeType(value, options) {
        var raw = String(value || '').trim().toLowerCase();
        if (!raw) return '';
        var mime = raw.split(';')[0].trim();
        if (
            mime.length > 127 ||
            /[\u0000-\u001f\u007f]/.test(raw) ||
            !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime)
        ) {
            if (options && options.optional) return '';
            throw securityError('CONTENT_MIME_INVALID', 'The MIME type is invalid.');
        }
        return mime;
    }

    function expectedMimeTypeForPath(value) {
        var path = String(value || '').split(/[?#]/)[0].toLowerCase();
        var filename = path.split('/').pop() || '';
        var extension = filename.indexOf('.') >= 0 ? filename.split('.').pop() : '';
        return EXTENSION_MIME_TYPES[extension] || '';
    }

    function mimeFamiliesCompatible(expected, supplied) {
        if (!expected || !supplied || expected === supplied) return true;
        if (supplied === 'application/octet-stream') return true;
        if (expected === 'application/javascript' && supplied === 'text/javascript') return true;
        if (expected === 'application/json' && (supplied === 'text/json' || supplied === 'text/plain')) return true;
        return false;
    }

    function resolveDownloadMimeType(url, suppliedMime, expectedMime) {
        var expected = normalizeMimeType(expectedMime, { optional: true }) || expectedMimeTypeForPath(url);
        var supplied = normalizeMimeType(suppliedMime, { optional: true });
        if (expected && supplied && !mimeFamiliesCompatible(expected, supplied)) {
            var expectedActive = !!ACTIVE_MIME_TYPES[expected];
            var suppliedActive = !!ACTIVE_MIME_TYPES[supplied];
            var expectedFamily = expected.split('/')[0];
            var suppliedFamily = supplied.split('/')[0];
            if (expectedActive || suppliedActive || expectedFamily !== suppliedFamily) {
                throw securityError(
                    'CONTENT_MIME_MISMATCH',
                    'The response MIME type ' + supplied + ' does not match ' + expected + '.'
                );
            }
        }
        return expected || supplied || 'application/octet-stream';
    }

    function hasZipMagic(bytesInput) {
        var bytes = bytesInput instanceof Uint8Array
            ? bytesInput
            : new Uint8Array(bytesInput || 0);
        return bytes.length >= 4 &&
            bytes[0] === 0x50 &&
            bytes[1] === 0x4b &&
            (
                (bytes[2] === 0x03 && bytes[3] === 0x04) ||
                (bytes[2] === 0x05 && bytes[3] === 0x06) ||
                (bytes[2] === 0x07 && bytes[3] === 0x08)
            );
    }

    function assertMimeBytes(path, mimeType, bytesInput) {
        var mime = normalizeMimeType(mimeType, { optional: true }) || expectedMimeTypeForPath(path);
        if (mime === 'application/zip' && !hasZipMagic(bytesInput)) {
            throw securityError('CONTENT_ZIP_SIGNATURE_INVALID', 'The ZIP file does not have a valid ZIP signature.');
        }
        return mime || 'application/octet-stream';
    }

    function assertManifestResponse(response, url) {
        var mime = '';
        try {
            mime = normalizeMimeType(response && response.headers && response.headers.get('content-type'), {
                optional: true
            });
        } catch (error) {
            throw error;
        }
        if (
            mime &&
            mime !== 'application/json' &&
            mime !== 'text/json' &&
            mime !== 'text/plain' &&
            mime !== 'application/octet-stream'
        ) {
            throw securityError('MANIFEST_MIME_INVALID', 'Manifest returned executable or unexpected MIME type: ' + mime);
        }
        var length = Number(response && response.headers && response.headers.get('content-length') || 0);
        if (length > 1024 * 1024) {
            throw securityError('MANIFEST_TOO_LARGE', 'Manifest exceeds the 1 MiB size limit: ' + String(url || ''));
        }
        return true;
    }

    function assertSafeObjectGraph(value, options) {
        var opts = options || {};
        var maxDepth = Math.max(1, Number(opts.maxDepth) || 32);
        var maxNodes = Math.max(1, Number(opts.maxNodes) || 50000);
        var seen = typeof WeakSet === 'function' ? new WeakSet() : null;
        var nodes = 0;

        function visit(current, depth) {
            if (!current || typeof current !== 'object') return;
            if (depth > maxDepth) {
                throw securityError('CONTENT_OBJECT_TOO_DEEP', 'The JSON object is nested too deeply.');
            }
            if (seen) {
                if (seen.has(current)) return;
                seen.add(current);
            }
            nodes += 1;
            if (nodes > maxNodes) {
                throw securityError('CONTENT_OBJECT_TOO_LARGE', 'The JSON object contains too many values.');
            }
            Object.keys(current).forEach(function (key) {
                if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
                    throw securityError(
                        'CONTENT_OBJECT_KEY_FORBIDDEN',
                        'The JSON object contains a forbidden property name.'
                    );
                }
                visit(current[key], depth + 1);
            });
        }

        visit(value, 0);
        return value;
    }

    async function readJsonResponse(response, url, options) {
        var opts = options || {};
        var maxBytes = Math.max(1024, Number(opts.maxBytes) || 1024 * 1024);
        assertManifestResponse(response, url);
        var text = await response.text();
        var size = typeof TextEncoder === 'function'
            ? new TextEncoder().encode(text).byteLength
            : text.length;
        if (size > maxBytes) {
            throw securityError('MANIFEST_TOO_LARGE', 'Manifest exceeds the configured size limit.');
        }
        var value;
        try {
            value = JSON.parse(text);
        } catch (error) {
            throw securityError('MANIFEST_JSON_INVALID', 'Manifest is not valid JSON.');
        }
        assertSafeObjectGraph(value, opts);
        return { text: text, value: value };
    }

    function isBundledUrl(urlInput) {
        var parsed;
        try {
            parsed = new URL(urlInput, global.location && global.location.href);
        } catch (e) {
            return false;
        }
        if (global.location && parsed.origin !== global.location.origin) return false;
        var path = String(parsed.pathname || '').replace(/\/+/g, '/');
        return (
            path.indexOf('/apps/') === 0 ||
            path.indexOf('/sheet/4/coc/225/test-apps/') === 0
        );
    }

    function rebasePortableBundledUrl(urlInput, baseUrl) {
        var resolved = resolveHttpUrl(urlInput, baseUrl || (global.location && global.location.href));
        if (!global.location || !global.location.href) return resolved;
        try {
            var current = new URL(global.location.href);
            var parsed = new URL(resolved, current.href);
            var path = String(parsed.pathname || '').replace(/\/+/g, '/');
            var bundledPath = path.indexOf('/apps/') === 0 ||
                path.indexOf('/sheet/4/coc/225/test-apps/') === 0;
            if (
                bundledPath &&
                parsed.protocol === current.protocol &&
                parsed.hostname === current.hostname &&
                parsed.origin !== current.origin
            ) {
                parsed.host = current.host;
                return parsed.toString();
            }
        } catch (e) {
            // resolveHttpUrl already validated the URL; retain it if rebasing is unavailable.
        }
        return resolved;
    }

    function applyAppTrust(appInput) {
        var app = Object.assign({}, appInput || {});
        var source = String(app.source || '').trim().toLowerCase();
        var locationHref = global.location && global.location.href;
        var manifestUrl = app.manifestUrl
            ? rebasePortableBundledUrl(app.manifestUrl, locationHref)
            : '';
        var url = rebasePortableBundledUrl(app.url, manifestUrl || locationHref);
        var downloaded = !!app.downloadedFiles ||
            source === 'downloaded' ||
            source === 'capp' ||
            source === 'imported-package';
        var vfsUrl = /\/_(?:vfs|vfsu|homeu)\//i.test(new URL(url).pathname);
        var bundled = !downloaded && !vfsUrl && isBundledUrl(url) && (!manifestUrl || isBundledUrl(manifestUrl));
        app.url = url;
        if (manifestUrl) app.manifestUrl = manifestUrl;
        if (app.icon && !/^data:/i.test(String(app.icon || ''))) {
            app.icon = rebasePortableBundledUrl(app.icon, manifestUrl || locationHref);
        }
        if (app.package && typeof app.package === 'object' && app.package.baseUrl) {
            app.package = Object.assign({}, app.package, {
                baseUrl: rebasePortableBundledUrl(app.package.baseUrl, manifestUrl || locationHref)
            });
        }
        app.contentTrust = bundled ? 'bundled' : 'isolated';
        app.isolatedContent = !bundled;
        return app;
    }

    function validateManifest(manifestInput, options) {
        var opts = options || {};
        if (!manifestInput || typeof manifestInput !== 'object' || Array.isArray(manifestInput)) {
            throw securityError('MANIFEST_OBJECT_REQUIRED', 'Manifest must be a JSON object.');
        }
        assertSafeObjectGraph(manifestInput);
        var manifest = Object.assign({}, manifestInput);
        var manifestUrl = opts.manifestUrl
            ? resolveHttpUrl(opts.manifestUrl, global.location && global.location.href)
            : (manifest.manifestUrl
                ? resolveHttpUrl(manifest.manifestUrl, global.location && global.location.href)
                : '');
        var name = String(manifest.name || '').trim();
        if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) {
            throw securityError('MANIFEST_NAME_INVALID', 'Manifest name is missing or invalid.');
        }
        manifest.name = name;
        var rawAppUrl = String(manifest.url || '').trim();
        var appUrlBase = /\/_(?:vfs|vfsu|homeu)\//i.test(rawAppUrl)
            ? (global.location && global.location.href)
            : '';
        manifest.url = appUrlBase
            ? resolveHttpUrl(rawAppUrl, appUrlBase)
            : resolveManifestResourceUrl(rawAppUrl, manifestUrl);
        if (manifestUrl) manifest.manifestUrl = manifestUrl;
        if (manifest.icon) {
            var rawIconUrl = String(manifest.icon || '').trim();
            var iconUrlBase = /\/_(?:vfs|vfsu|homeu)\//i.test(rawIconUrl)
                ? (global.location && global.location.href)
                : '';
            manifest.icon = iconUrlBase
                ? resolveIconUrl(rawIconUrl, iconUrlBase)
                : resolveManifestResourceUrl(rawIconUrl, manifestUrl);
        }
        if (manifest.package !== undefined) {
            if (!manifest.package || typeof manifest.package !== 'object' || Array.isArray(manifest.package)) {
                throw securityError('MANIFEST_PACKAGE_INVALID', 'Manifest package must be an object.');
            }
            var packageConfig = Object.assign({}, manifest.package);
            packageConfig.baseUrl = resolveManifestResourceUrl(packageConfig.baseUrl, manifestUrl);
            packageConfig.files = validatePackageFiles(packageConfig.files);
            if (!packageConfig.files.length) {
                throw securityError('MANIFEST_PACKAGE_EMPTY', 'Manifest package contains no files.');
            }
            manifest.package = packageConfig;
        }
        return applyAppTrust(manifest);
    }

    function buildLaunchUrl(appInput, urlInput) {
        var app = applyAppTrust(Object.assign({}, appInput || {}, {
            url: urlInput || (appInput && appInput.url)
        }));
        var parsed = new URL(app.url);
        if (app.isolatedContent) parsed.searchParams.set('__cocTier', 'isolated');
        return parsed.toString();
    }

    function sandboxForApp(appInput) {
        var app = applyAppTrust(appInput || {});
        return app.isolatedContent
            ? 'allow-scripts allow-modals allow-downloads allow-same-origin'
            : 'allow-scripts allow-forms allow-popups allow-modals allow-same-origin allow-downloads';
    }

    function canPopout(appInput) {
        return !applyAppTrust(appInput || {}).isolatedContent;
    }

    global.VellumContentSecurity = Object.freeze({
        version: VERSION,
        securityError: securityError,
        requireRelativePath: requireRelativePath,
        validateArchiveEntries: validateArchiveEntries,
        validatePackageFiles: validatePackageFiles,
        resolveHttpUrl: resolveHttpUrl,
        resolveManifestResourceUrl: resolveManifestResourceUrl,
        resolveIconUrl: resolveIconUrl,
        normalizeMimeType: normalizeMimeType,
        expectedMimeTypeForPath: expectedMimeTypeForPath,
        resolveDownloadMimeType: resolveDownloadMimeType,
        assertMimeBytes: assertMimeBytes,
        assertManifestResponse: assertManifestResponse,
        assertSafeObjectGraph: assertSafeObjectGraph,
        readJsonResponse: readJsonResponse,
        hasZipMagic: hasZipMagic,
        applyAppTrust: applyAppTrust,
        validateManifest: validateManifest,
        buildLaunchUrl: buildLaunchUrl,
        sandboxForApp: sandboxForApp,
        canPopout: canPopout,
        _test: Object.freeze({
            decodePath: decodePath,
            isBundledUrl: isBundledUrl,
            rebasePortableBundledUrl: rebasePortableBundledUrl
        })
    });
})(window);
