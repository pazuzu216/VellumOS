/**
 * vault-sync.js — Vault sync (server push/pull) and local export/import.
 *
 * Server sync uses incremental per-file operations:
 *   Push: compare local wrapped_keys vs server manifest → upload changed files
 *   Pull: compare server manifest vs local → download missing/newer files
 *
 * Local export/import uses TAR + Brotli bundles (.vault.br).
 *
 * Server directory structure:
 *   appdata/coc/vaults/{vaultId}/
 *   ├── _manifest.json
 *   ├── _vault.json
 *   ├── _kdf.json
 *   ├── {id}.enc  (encrypted blob)
 *   └── {id}.key  (wrapped_key entry JSON)
 *
 * MUST load AFTER: virtual-fs.js, vault-crypto.js, vault-manager.js, server-files.js
 * MUST load BEFORE: file-manager.js
 */
(function () {
    'use strict';

    var SERVER_VAULT_DIR = 'appdata/coc/vaults';

    // --- Binary <-> Base64 helpers ---

    function arrayBufferToBase64(ab) {
        var bytes = ab instanceof Uint8Array ? ab : new Uint8Array(ab);
        var binary = '';
        for (var i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }

    function base64ToArrayBuffer(b64) {
        var binary = atob(b64);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes.buffer;
    }

    function base64ToUint8Array(b64) {
        return new Uint8Array(base64ToArrayBuffer(b64));
    }

    // --- Serialization: wrapped_key entry <-> JSON ---

    var BINARY_FIELDS = [
        'encryptedName', 'encryptedParent', 'wrappedDEK'
    ];
    var UINT8_FIELDS = [
        'nameIV', 'parentIV', 'dekIV', 'contentIV'
    ];

    function serializeKeyRecord(k) {
        var obj = {};
        var allKeys = Object.keys(k);
        for (var i = 0; i < allKeys.length; i++) {
            var key = allKeys[i];
            var val = k[key];
            if (BINARY_FIELDS.indexOf(key) !== -1 && val) {
                obj[key] = arrayBufferToBase64(val);
            } else if (UINT8_FIELDS.indexOf(key) !== -1 && val) {
                obj[key] = arrayBufferToBase64(val);
            } else {
                obj[key] = val;
            }
        }
        return obj;
    }

    function deserializeKeyRecord(obj) {
        var k = {};
        var allKeys = Object.keys(obj);
        for (var i = 0; i < allKeys.length; i++) {
            var key = allKeys[i];
            var val = obj[key];
            if (BINARY_FIELDS.indexOf(key) !== -1 && val) {
                k[key] = base64ToArrayBuffer(val);
            } else if (UINT8_FIELDS.indexOf(key) !== -1 && val) {
                k[key] = base64ToUint8Array(val);
            } else {
                k[key] = val;
            }
        }
        return k;
    }

    // --- Serialization: vault record <-> JSON ---

    var VAULT_BINARY_FIELDS = ['wrappedVMK', 'recoveryWrappedVMK'];
    var VAULT_UINT8_FIELDS = ['vmkIV', 'recoverySalt', 'recoveryIV'];

    function serializeVaultRecord(v) {
        var obj = {};
        var allKeys = Object.keys(v);
        for (var i = 0; i < allKeys.length; i++) {
            var key = allKeys[i];
            var val = v[key];
            if (VAULT_BINARY_FIELDS.indexOf(key) !== -1 && val) {
                obj[key] = arrayBufferToBase64(val);
            } else if (VAULT_UINT8_FIELDS.indexOf(key) !== -1 && val) {
                obj[key] = arrayBufferToBase64(val);
            } else if (key === 'salt' && val instanceof Uint8Array) {
                obj[key] = arrayBufferToBase64(val);
            } else {
                obj[key] = val;
            }
        }
        return obj;
    }

    function deserializeVaultRecord(obj) {
        var v = {};
        var allKeys = Object.keys(obj);
        for (var i = 0; i < allKeys.length; i++) {
            var key = allKeys[i];
            var val = obj[key];
            if (VAULT_BINARY_FIELDS.indexOf(key) !== -1 && val) {
                v[key] = base64ToArrayBuffer(val);
            } else if (VAULT_UINT8_FIELDS.indexOf(key) !== -1 && val) {
                v[key] = base64ToUint8Array(val);
            } else if (key === 'salt' && typeof val === 'string' && val.length > 0) {
                v[key] = base64ToUint8Array(val);
            } else {
                v[key] = val;
            }
        }
        return v;
    }

    // --- Server download helper: base64 content → Uint8Array ---

    function downloadBinary(filePath) {
        return window.serverFiles.downloadFile(filePath).then(function (result) {
            var content = (result.content || '').replace(/\s+/g, '');
            if (!content) return new Uint8Array(0);
            return base64ToUint8Array(content);
        });
    }

    function downloadJSON(filePath) {
        return window.serverFiles.downloadFile(filePath).then(function (result) {
            var content = result.content || '';
            // Content is base64-encoded — decode to string
            var decoded = atob(content.replace(/\s+/g, ''));
            return JSON.parse(decoded);
        });
    }

    function uploadJSON(filename, data, dirPath) {
        var json = JSON.stringify(data);
        var bytes = new TextEncoder().encode(json);
        return window.serverFiles.uploadFile(filename, bytes, dirPath);
    }

    function uploadBinary(filename, data, dirPath) {
        var bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
        return window.serverFiles.uploadFile(filename, bytes, dirPath);
    }

    // ==========================================================
    // INCREMENTAL SERVER SYNC
    // ==========================================================

    /**
     * Push vault data to server (incremental).
     * Compares local wrapped_keys timestamps with server manifest.
     * Only uploads new/changed files.
     *
     * @param {string} vaultId
     * @param {function} [onProgress]  Called with (current, total, filename)
     * @returns {Promise<{pushed: number, skipped: number, deleted: number}>}
     */
    function pushVault(vaultId, onProgress) {
        if (!window.vaultManager.isUnlocked(vaultId)) {
            return Promise.reject(new Error('Vault must be unlocked to push'));
        }

        var serverDir = SERVER_VAULT_DIR + '/' + vaultId;
        var manifest = {};
        var localKeys;
        var vaultRecord;
        var globalKDF;

        // Step 1: Get local data
        return Promise.all([
            window.virtualFS.getWrappedKeysForVault(vaultId),
            window.virtualFS.getVault(vaultId),
            window.virtualFS.getVault('_global_kdf')
        ]).then(function (results) {
            localKeys = results[0];
            vaultRecord = results[1];
            globalKDF = results[2];

            if (!vaultRecord) return Promise.reject(new Error('Vault record not found'));

            // Step 2: Ensure server directory exists
            return window.serverFiles.mkdir(SERVER_VAULT_DIR).catch(function () {});
        }).then(function () {
            return window.serverFiles.mkdir(serverDir).catch(function () {});
        }).then(function () {
            // Step 3: Download server manifest (or empty)
            return downloadJSON(serverDir + '/_manifest.json').catch(function () {
                return { files: {} };
            });
        }).then(function (remoteManifest) {
            manifest = remoteManifest.files || {};

            // Step 4: Compare and upload changed files
            var total = localKeys.length;
            var pushed = 0;
            var skipped = 0;
            var current = 0;

            // Build set of local IDs for deletion check
            var localIds = {};
            for (var i = 0; i < localKeys.length; i++) {
                localIds[localKeys[i].id] = true;
            }

            // Upload each changed file sequentially to avoid flooding
            var chain = Promise.resolve();
            for (var j = 0; j < localKeys.length; j++) {
                (function (key) {
                    chain = chain.then(function () {
                        current++;
                        var remoteEntry = manifest[key.id];
                        // Skip if server has same or newer version
                        if (remoteEntry && remoteEntry.modified >= key.modified) {
                            skipped++;
                            if (onProgress) onProgress(current, total, '(unchanged)');
                            return;
                        }

                        // Upload encrypted blob
                        return window.virtualFS._raw.read(key.storagePath).then(function (blobResult) {
                            var blobData = blobResult.data;
                            var blobBytes;
                            if (blobData instanceof ArrayBuffer) {
                                blobBytes = new Uint8Array(blobData);
                            } else if (blobData instanceof Uint8Array) {
                                blobBytes = blobData;
                            } else if (typeof blobData === 'string') {
                                blobBytes = new TextEncoder().encode(blobData);
                            } else {
                                blobBytes = new Uint8Array(0);
                            }

                            // Upload .enc (blob) and .key (wrapped_key JSON)
                            return uploadBinary(key.id + '.enc', blobBytes, serverDir).then(function () {
                                return uploadJSON(key.id + '.key', serializeKeyRecord(key), serverDir);
                            }).then(function () {
                                pushed++;
                                if (onProgress) onProgress(current, total, key.id.substring(0, 8) + '...');
                            });
                        });
                    });
                })(localKeys[j]);
            }

            return chain.then(function () {
                // Step 5: Delete server files that no longer exist locally
                var deletePromises = [];
                var deleted = 0;
                var manifestIds = Object.keys(manifest);
                for (var d = 0; d < manifestIds.length; d++) {
                    if (!localIds[manifestIds[d]]) {
                        (function (id) {
                            deletePromises.push(
                                window.serverFiles.deleteFile(serverDir + '/' + id + '.enc')
                                    .catch(function () {})
                                    .then(function () {
                                        return window.serverFiles.deleteFile(serverDir + '/' + id + '.key')
                                            .catch(function () {});
                                    })
                            );
                            deleted++;
                        })(manifestIds[d]);
                    }
                }

                return Promise.all(deletePromises).then(function () {
                    // Step 6: Upload updated manifest, vault record, KDF
                    var newManifest = { files: {}, vaultName: vaultRecord.name, lastPush: Date.now() };
                    for (var m = 0; m < localKeys.length; m++) {
                        var lk = localKeys[m];
                        newManifest.files[lk.id] = {
                            modified: lk.modified,
                            size: lk.size,
                            originalSize: lk.originalSize
                        };
                    }

                    return Promise.all([
                        uploadJSON('_manifest.json', newManifest, serverDir),
                        uploadJSON('_vault.json', serializeVaultRecord(vaultRecord), serverDir),
                        globalKDF ? uploadJSON('_kdf.json', serializeVaultRecord(globalKDF), serverDir) : Promise.resolve()
                    ]).then(function () {
                        return { pushed: pushed, skipped: skipped, deleted: deleted };
                    });
                });
            });
        });
    }

    /**
     * Pull vault data from server (incremental).
     * Downloads missing/newer files from server manifest.
     *
     * @param {string} remoteVaultId  Vault ID on server
     * @param {string} password  Password to unlock after import
     * @param {function} [onProgress]  Called with (current, total, filename)
     * @returns {Promise<{pulled: number, skipped: number, vaultId: string}>}
     */
    function pullVault(remoteVaultId, password, onProgress) {
        var serverDir = SERVER_VAULT_DIR + '/' + remoteVaultId;
        var remoteManifest;
        var remoteVaultRecord;
        var remoteKDF;

        // Step 1: Download manifest, vault record, KDF
        return downloadJSON(serverDir + '/_manifest.json').then(function (manifest) {
            remoteManifest = manifest;
            return downloadJSON(serverDir + '/_vault.json');
        }).then(function (vaultJSON) {
            remoteVaultRecord = deserializeVaultRecord(vaultJSON);
            return downloadJSON(serverDir + '/_kdf.json').catch(function () { return null; });
        }).then(function (kdfJSON) {
            if (kdfJSON) remoteKDF = deserializeVaultRecord(kdfJSON);

            // Step 2: Import KDF config if not exists locally
            var kdfPromise;
            if (remoteKDF) {
                kdfPromise = window.virtualFS.getVault('_global_kdf').then(function (existing) {
                    if (!existing) {
                        return window.virtualFS.putVault(remoteKDF);
                    }
                });
            } else {
                kdfPromise = Promise.resolve();
            }

            return kdfPromise;
        }).then(function () {
            // Step 3: Import vault record if not exists locally
            return window.virtualFS.getVault(remoteVaultId).then(function (existing) {
                if (!existing) {
                    return window.virtualFS.putVault(remoteVaultRecord);
                }
            });
        }).then(function () {
            // Step 4: Unlock vault
            return window.vaultManager.unlockVaults(password).then(function (ok) {
                if (!ok) return Promise.reject(new Error('Wrong password — could not unlock vault'));
            });
        }).then(function () {
            // Step 5: Compare manifest with local wrapped_keys
            return window.virtualFS.getWrappedKeysForVault(remoteVaultId);
        }).then(function (localKeys) {
            var localById = {};
            for (var i = 0; i < localKeys.length; i++) {
                localById[localKeys[i].id] = localKeys[i];
            }

            var fileIds = Object.keys(remoteManifest.files || {});
            var total = fileIds.length;
            var pulled = 0;
            var skipped = 0;
            var current = 0;

            // Download each missing/newer file sequentially
            var chain = Promise.resolve();
            for (var j = 0; j < fileIds.length; j++) {
                (function (fileId) {
                    chain = chain.then(function () {
                        current++;
                        var remoteEntry = remoteManifest.files[fileId];
                        var localKey = localById[fileId];

                        // Skip if local is same or newer
                        if (localKey && localKey.modified >= remoteEntry.modified) {
                            skipped++;
                            if (onProgress) onProgress(current, total, '(unchanged)');
                            return;
                        }

                        // Download .key and .enc
                        return Promise.all([
                            downloadJSON(serverDir + '/' + fileId + '.key'),
                            downloadBinary(serverDir + '/' + fileId + '.enc')
                        ]).then(function (results) {
                            var keyRecord = deserializeKeyRecord(results[0]);
                            var encBlob = results[1];

                            // Store wrapped key
                            return window.virtualFS.putWrappedKey(keyRecord).then(function () {
                                // Store blob at the opaque storage path
                                return window.virtualFS._raw.write(
                                    keyRecord.storagePath,
                                    encBlob.buffer.slice(encBlob.byteOffset, encBlob.byteOffset + encBlob.byteLength),
                                    'system',
                                    keyRecord.mimeType || 'application/octet-stream'
                                );
                            }).then(function () {
                                // Update metadata with vault info
                                return window.virtualFS._raw.updateMetadata(keyRecord.storagePath, {
                                    vaultId: keyRecord.vaultId,
                                    encryption: 'e2ee',
                                    compression: keyRecord.compression || 'none'
                                });
                            }).then(function () {
                                pulled++;
                                if (onProgress) onProgress(current, total, fileId.substring(0, 8) + '...');
                            });
                        });
                    });
                })(fileIds[j]);
            }

            return chain.then(function () {
                // Step 6: Ensure vault directory marker exists
                var dirPath = remoteVaultRecord.dirPath || ('Vaults/' + remoteVaultRecord.name);
                return window.virtualFS._raw.mkdir('Vaults', 'system').catch(function () {}).then(function () {
                    return window.virtualFS._raw.mkdir(dirPath, 'system').catch(function () {});
                }).then(function () {
                    return { pulled: pulled, skipped: skipped, vaultId: remoteVaultId };
                });
            });
        });
    }

    /**
     * List vaults available on the server.
     * @returns {Promise<Array<{vaultId: string, name: string, fileCount: number, lastPush: number}>>}
     */
    function listRemoteVaults() {
        return window.serverFiles.listDir(SERVER_VAULT_DIR).then(function (entries) {
            // Filter directories (vault IDs)
            var dirs = entries.filter(function (e) {
                return e.name.indexOf('vault_') === 0;
            });

            // Download manifest for each vault
            var promises = dirs.map(function (dir) {
                return downloadJSON(SERVER_VAULT_DIR + '/' + dir.name + '/_manifest.json')
                    .then(function (manifest) {
                        return {
                            vaultId: dir.name,
                            name: manifest.vaultName || dir.name,
                            fileCount: Object.keys(manifest.files || {}).length,
                            lastPush: manifest.lastPush || 0
                        };
                    })
                    .catch(function () {
                        return {
                            vaultId: dir.name,
                            name: dir.name,
                            fileCount: 0,
                            lastPush: 0
                        };
                    });
            });

            return Promise.all(promises);
        }).catch(function () {
            return []; // Server dir doesn't exist yet
        });
    }

    /**
     * Delete a vault's data from the server.
     * @param {string} vaultId
     * @returns {Promise}
     */
    function deleteRemoteVault(vaultId) {
        var serverDir = SERVER_VAULT_DIR + '/' + vaultId;
        return window.serverFiles.listDir(serverDir).then(function (entries) {
            // Delete all files in the vault directory
            var deletes = entries.map(function (e) {
                return window.serverFiles.deleteFile(serverDir + '/' + e.name).catch(function () {});
            });
            return Promise.all(deletes);
        }).then(function () {
            return window.serverFiles.removeDir(serverDir).catch(function () {});
        });
    }

    // ==========================================================
    // LOCAL EXPORT/IMPORT (TAR + Brotli bundle)
    // ==========================================================

    /**
     * Export a vault as a .vault.br bundle (Brotli-compressed TAR).
     * Vault must be unlocked.
     *
     * @param {string} vaultId
     * @returns {Promise<Uint8Array>}  The compressed bundle
     */
    function exportVaultBundle(vaultId) {
        if (!window.vaultManager.isUnlocked(vaultId)) {
            return Promise.reject(new Error('Vault must be unlocked to export'));
        }

        return Promise.all([
            window.virtualFS.getVault(vaultId),
            window.virtualFS.getVault('_global_kdf'),
            window.virtualFS.getWrappedKeysForVault(vaultId)
        ]).then(function (results) {
            var vaultRecord = results[0];
            var globalKDF = results[1];
            var keys = results[2];

            if (!vaultRecord) return Promise.reject(new Error('Vault record not found'));

            // Collect all blob data
            var blobPromises = keys.map(function (k) {
                return window.virtualFS._raw.read(k.storagePath).then(function (result) {
                    var data = result.data;
                    if (data instanceof ArrayBuffer) return new Uint8Array(data);
                    if (data instanceof Uint8Array) return data;
                    if (typeof data === 'string') return new TextEncoder().encode(data);
                    return new Uint8Array(0);
                }).catch(function () {
                    return new Uint8Array(0);
                });
            });

            return Promise.all(blobPromises).then(function (blobs) {
                // Build TAR file array
                var files = [];
                var enc = new TextEncoder();

                // manifest.json
                var manifest = {
                    version: 2,
                    vaultId: vaultId,
                    vaultName: vaultRecord.name,
                    fileCount: keys.length,
                    exportDate: Date.now()
                };
                files.push({ name: 'manifest.json', data: enc.encode(JSON.stringify(manifest)) });

                // vault.json
                files.push({ name: 'vault.json', data: enc.encode(JSON.stringify(serializeVaultRecord(vaultRecord))) });

                // global_kdf.json
                if (globalKDF) {
                    files.push({ name: 'global_kdf.json', data: enc.encode(JSON.stringify(serializeVaultRecord(globalKDF))) });
                }

                // keys/{id}.json and blobs/{id}.bin
                for (var i = 0; i < keys.length; i++) {
                    files.push({
                        name: 'keys/' + keys[i].id + '.json',
                        data: enc.encode(JSON.stringify(serializeKeyRecord(keys[i])))
                    });
                    files.push({
                        name: 'blobs/' + keys[i].id + '.bin',
                        data: blobs[i]
                    });
                }

                return window.brotliTar.compressTarBr(files);
            });
        });
    }

    /**
     * Import a vault from a .vault.br bundle.
     *
     * @param {Uint8Array} bundleData  The compressed bundle
     * @param {string} password  Password to unlock after import
     * @returns {Promise<{vaultId: string, name: string}>}
     */
    function importVaultBundle(bundleData, password) {
        return window.brotliTar.decompressTarBr(bundleData).then(function (files) {
            // Parse files into a map
            var fileMap = {};
            for (var i = 0; i < files.length; i++) {
                fileMap[files[i].name] = files[i].data;
            }

            var dec = new TextDecoder();

            // Parse manifest
            if (!fileMap['manifest.json']) return Promise.reject(new Error('Invalid bundle: missing manifest'));
            var manifest = JSON.parse(dec.decode(fileMap['manifest.json']));
            if (!manifest.vaultId) return Promise.reject(new Error('Invalid bundle: missing vaultId'));

            // Parse vault record
            if (!fileMap['vault.json']) return Promise.reject(new Error('Invalid bundle: missing vault.json'));
            var vaultRecord = deserializeVaultRecord(JSON.parse(dec.decode(fileMap['vault.json'])));

            // Parse global KDF
            var globalKDF = null;
            if (fileMap['global_kdf.json']) {
                globalKDF = deserializeVaultRecord(JSON.parse(dec.decode(fileMap['global_kdf.json'])));
            }

            // Check for duplicate vault name
            return window.virtualFS.listVaults().then(function (vaults) {
                var dup = vaults.some(function (v) {
                    return v.id !== '_global_kdf' && v.id !== manifest.vaultId && v.dirPath === vaultRecord.dirPath;
                });
                if (dup) return Promise.reject(new Error('A vault named "' + vaultRecord.name + '" already exists'));
                return null;
            }).then(function () {
                // Import global KDF if not exists
                if (globalKDF) {
                    return window.virtualFS.getVault('_global_kdf').then(function (existing) {
                        if (!existing) return window.virtualFS.putVault(globalKDF);
                    });
                }
            }).then(function () {
                // Import vault record
                return window.virtualFS.putVault(vaultRecord);
            }).then(function () {
                // Import wrapped keys and blobs
                var keyFiles = Object.keys(fileMap).filter(function (n) { return n.indexOf('keys/') === 0; });
                var chain = Promise.resolve();

                for (var j = 0; j < keyFiles.length; j++) {
                    (function (keyFile) {
                        chain = chain.then(function () {
                            var keyRecord = deserializeKeyRecord(JSON.parse(dec.decode(fileMap[keyFile])));
                            var blobFile = 'blobs/' + keyRecord.id + '.bin';
                            var blobData = fileMap[blobFile] || new Uint8Array(0);

                            // Store wrapped key
                            return window.virtualFS.putWrappedKey(keyRecord).then(function () {
                                // Store blob at opaque storage path
                                var abData = blobData instanceof Uint8Array ?
                                    blobData.buffer.slice(blobData.byteOffset, blobData.byteOffset + blobData.byteLength) :
                                    blobData;
                                return window.virtualFS._raw.write(
                                    keyRecord.storagePath,
                                    abData,
                                    'system',
                                    keyRecord.mimeType || 'application/octet-stream'
                                );
                            }).then(function () {
                                return window.virtualFS._raw.updateMetadata(keyRecord.storagePath, {
                                    vaultId: keyRecord.vaultId,
                                    encryption: 'e2ee',
                                    compression: keyRecord.compression || 'none'
                                });
                            });
                        });
                    })(keyFiles[j]);
                }

                return chain;
            }).then(function () {
                // Create vault directory marker
                var dirPath = vaultRecord.dirPath || ('Vaults/' + vaultRecord.name);
                return window.virtualFS._raw.mkdir('Vaults', 'system').catch(function () {}).then(function () {
                    return window.virtualFS._raw.mkdir(dirPath, 'system').catch(function () {});
                });
            }).then(function () {
                // Unlock with password
                return window.vaultManager.unlockVaults(password).then(function (ok) {
                    if (!ok) return Promise.reject(new Error('Import succeeded but wrong password'));
                    return { vaultId: manifest.vaultId, name: vaultRecord.name };
                });
            });
        });
    }

    // ==========================================================
    // PUBLIC API
    // ==========================================================

    window.vaultSync = {
        // Server sync
        pushVault: pushVault,
        pullVault: pullVault,
        listRemoteVaults: listRemoteVaults,
        deleteRemoteVault: deleteRemoteVault,
        // Local export/import
        exportVaultBundle: exportVaultBundle,
        importVaultBundle: importVaultBundle
    };
})();
