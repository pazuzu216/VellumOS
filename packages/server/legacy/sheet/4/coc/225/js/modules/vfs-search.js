/**
 * vfs-search.js — Full-Text Search for VFS files.
 *
 * In-memory inverted index built on vault unlock, cleared on lock.
 * Only indexes text MIME types under 1MB.
 *
 * MUST load AFTER: virtual-fs.js, secure-vfs.js, vault-manager.js
 */
(function () {
    'use strict';

    var MAX_INDEX_SIZE = 1024 * 1024; // 1MB max file size to index
    var MIN_WORD_LENGTH = 2;

    var _index = {};     // word → Set<path>
    var _allEntries = {}; // path → { name, isDir }  — all files and dirs for name matching
    var _indexed = false;
    var _indexing = false;

    var TEXT_MIMES = [
        'text/', 'application/json', 'application/javascript',
        'application/xml', 'application/xhtml+xml'
    ];

    var TEXT_EXTS = [
        'txt', 'md', 'css', 'js', 'html', 'htm', 'xml', 'json',
        'csv', 'log', 'ini', 'cfg', 'conf', 'yaml', 'yml', 'toml',
        'sh', 'bat', 'ps1', 'py', 'rb', 'php', 'c', 'cpp', 'h',
        'java', 'ts', 'tsx', 'jsx', 'sql', 'env', 'svg'
    ];

    function isTextFile(mimeType, fileName) {
        if (mimeType) {
            var lower = mimeType.toLowerCase();
            for (var i = 0; i < TEXT_MIMES.length; i++) {
                if (lower.indexOf(TEXT_MIMES[i]) === 0) return true;
            }
            if (lower.indexOf('+xml') !== -1 || lower.indexOf('+json') !== -1) return true;
        }
        if (fileName) {
            var ext = fileName.split('.').pop().toLowerCase();
            return TEXT_EXTS.indexOf(ext) !== -1;
        }
        return false;
    }

    function tokenize(text) {
        if (!text || typeof text !== 'string') return [];
        return text.toLowerCase().split(/\W+/).filter(function (w) {
            return w.length >= MIN_WORD_LENGTH;
        });
    }

    function addToIndex(path, text) {
        var words = tokenize(text);
        for (var i = 0; i < words.length; i++) {
            var w = words[i];
            if (!_index[w]) _index[w] = new Set();
            _index[w].add(path);
        }
    }

    /**
     * Recursively scan a VFS directory, reading and indexing text files.
     */
    function indexDirectory(dirPath) {
        return window.virtualFS.list(dirPath).then(function (entries) {
            var promises = [];
            for (var i = 0; i < entries.length; i++) {
                (function (entry) {
                    var fullPath = dirPath ? dirPath + '/' + entry.name : entry.name;
                    // Index every entry's name (files AND directories)
                    _allEntries[fullPath] = { name: entry.name, isDir: !!entry.isDir };
                    addToIndex(fullPath, entry.name);
                    if (entry.isDir) {
                        promises.push(indexDirectory(fullPath));
                    } else if (entry.size <= MAX_INDEX_SIZE && isTextFile(entry.mimeType, entry.name)) {
                        promises.push(
                            window.virtualFS.read(fullPath).then(function (result) {
                                var data = result.data;
                                var text = '';
                                if (typeof data === 'string') {
                                    text = data;
                                } else if (data instanceof ArrayBuffer) {
                                    text = new TextDecoder('utf-8').decode(data);
                                } else if (data instanceof Uint8Array) {
                                    text = new TextDecoder('utf-8').decode(data);
                                }
                                if (text) addToIndex(fullPath, text);
                            }).catch(function () {
                                // Skip files that can't be read (locked vault, permission denied, etc.)
                            })
                        );
                    }
                })(entries[i]);
            }
            return Promise.all(promises);
        }).catch(function () {
            // Skip directories that can't be listed
        });
    }

    /**
     * Build the search index by scanning all accessible VFS files.
     */
    function buildIndex() {
        if (_indexing) return Promise.resolve();
        _indexing = true;
        _index = {};
        _allEntries = {};
        _indexed = false;

        return indexDirectory('').then(function () {
            _indexed = true;
            _indexing = false;
        }).catch(function () {
            _indexing = false;
        });
    }

    /**
     * Search the index for files containing ALL query words (AND logic).
     * @param {string} query - Space-separated search terms
     * @returns {Array<string>} - Array of matching file paths
     */
    function search(query) {
        if (!_indexed || !query) return [];
        var words = tokenize(query);
        if (words.length === 0) return [];

        // 1. Inverted index search (AND: all words must appear in name or content)
        var resultSet = null;
        for (var i = 0; i < words.length; i++) {
            var w = words[i];
            var paths = _index[w];
            if (!paths || paths.size === 0) { resultSet = new Set(); break; }
            if (resultSet === null) {
                resultSet = new Set(paths);
            } else {
                var newSet = new Set();
                resultSet.forEach(function (p) {
                    if (paths.has(p)) newSet.add(p);
                });
                resultSet = newSet;
            }
        }
        if (!resultSet) resultSet = new Set();

        // 2. Name substring search: find entries whose name contains the raw query
        var lowerQuery = query.toLowerCase();
        var allPaths = Object.keys(_allEntries);
        for (var j = 0; j < allPaths.length; j++) {
            var entryName = _allEntries[allPaths[j]].name.toLowerCase();
            if (entryName.indexOf(lowerQuery) !== -1) {
                resultSet.add(allPaths[j]);
            }
        }

        return Array.from(resultSet);
    }

    /**
     * Clear the search index.
     */
    function clearIndex() {
        _index = {};
        _allEntries = {};
        _indexed = false;
        _indexing = false;
    }

    /**
     * Check if the index is built and ready.
     */
    function isIndexed() {
        return _indexed;
    }

    /**
     * Get entry info (name, isDir) for a path from the index.
     */
    function getEntryInfo(path) {
        return _allEntries[path] || null;
    }

    window.vfsSearch = {
        buildIndex: buildIndex,
        search: search,
        clearIndex: clearIndex,
        isIndexed: isIndexed,
        getEntryInfo: getEntryInfo
    };
})();
