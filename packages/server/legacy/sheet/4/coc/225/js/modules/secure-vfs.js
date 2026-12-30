/**
 * secure-vfs.js — Phase 2: Transparent E2EE wrapper for VFS with opaque paths.
 *
 * Vault files are stored at opaque paths (_ev/{vaultId}/{randomHex}) with
 * encrypted file names in wrapped_keys. Directory listings are reconstructed
 * on-the-fly by decrypting names from wrapped_keys entries.
 *
 * Pipeline:
 *   Write: plaintext → compress → encrypt → store at opaque path
 *   Read:  lookup opaque path → load → decrypt → decompress → return
 *   List:  decrypt names from wrapped_keys → filter by parent → return
 *
 * MUST load AFTER: virtual-fs.js, vault-crypto.js, vault-manager.js
 * MUST load BEFORE: window-manager.js, file-manager.js, custom-dialogs.js
 */
(function () {
    'use strict';

    // Capture the raw (unencrypted) VFS before wrapping
    var rawVFS = window.virtualFS;

    // MIME types that should NOT be compressed (already compressed or binary)
    var SKIP_COMPRESS_MIMES = [
        'image/', 'audio/', 'video/',
        'application/zip', 'application/gzip', 'application/x-rar',
        'application/x-7z', 'application/wasm',
        'application/octet-stream'
    ];

    // Minimum size to attempt compression (bytes)
    var MIN_COMPRESS_SIZE = 1024;

    // --- Helpers ---

    function normalizePath(p) {
        if (!p || typeof p !== 'string') return '';
        var n = p.replace(/\\/g, '/').replace(/\/+/g, '/');
        if (n.charAt(0) === '/') n = n.substring(1);
        if (n.length > 0 && n.charAt(n.length - 1) === '/') n = n.substring(0, n.length - 1);
        return n;
    }

    function shouldCompress(mimeType, dataSize) {
        if (dataSize < MIN_COMPRESS_SIZE) return false;
        if (!mimeType) return true;
        var lower = mimeType.toLowerCase();
        for (var i = 0; i < SKIP_COMPRESS_MIMES.length; i++) {
            if (lower.indexOf(SKIP_COMPRESS_MIMES[i]) === 0) return false;
        }
        return true;
    }

    function toUint8Array(data) {
        if (data instanceof Uint8Array) return data;
        if (data instanceof ArrayBuffer) return new Uint8Array(data);
        if (typeof data === 'string') return new TextEncoder().encode(data);
        return new TextEncoder().encode(String(data));
    }

    function isTextMime(mimeType) {
        if (!mimeType) return false;
        var lower = mimeType.toLowerCase();
        if (lower.indexOf('text/') === 0) return true;
        if (lower === 'application/json') return true;
        if (lower === 'application/javascript') return true;
        if (lower === 'application/xml') return true;
        if (lower.indexOf('+xml') !== -1) return true;
        if (lower.indexOf('+json') !== -1) return true;
        return false;
    }

    function toOriginalType(data, mimeType) {
        if (!(data instanceof Uint8Array)) return data;
        if (isTextMime(mimeType)) {
            return new TextDecoder().decode(data);
        }
        return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    }

    function tryCompress(uint8Data) {
        if (typeof window.brotliTar === 'undefined' ||
            typeof window.brotliTar.compress !== 'function') {
            return Promise.resolve(null);
        }
        try {
            return window.brotliTar.compress(uint8Data).then(function (compressed) {
                if (compressed && compressed.length < uint8Data.length) {
                    return compressed;
                }
                return null;
            }).catch(function () {
                return null;
            });
        } catch (e) {
            return Promise.resolve(null);
        }
    }

    function decompress(uint8Data) {
        if (typeof window.brotliTar === 'undefined' ||
            typeof window.brotliTar.decompress !== 'function') {
            return Promise.reject(new Error('Brotli decompressor not available'));
        }
        return window.brotliTar.decompress(uint8Data);
    }

    /**
     * Extract filename and relative parent path from a full path, relative to vault root.
     * e.g. path="Vaults/MyVault/sub/file.txt", vaultDir="Vaults/MyVault"
     *   → { fileName: "file.txt", relativeParent: "sub" }
     */
    function extractVaultRelative(fullPath, vaultDirPath) {
        var normalized = normalizePath(fullPath);
        var vaultDir = normalizePath(vaultDirPath);
        if (normalized.indexOf(vaultDir + '/') !== 0) return null;
        var relative = normalized.substring(vaultDir.length + 1);
        var lastSlash = relative.lastIndexOf('/');
        return {
            fileName: lastSlash >= 0 ? relative.substring(lastSlash + 1) : relative,
            relativeParent: lastSlash >= 0 ? relative.substring(0, lastSlash) : ''
        };
    }

    function getProtectedStorage(path) {
        if (!window.storageE2EE || typeof window.storageE2EE.isProtectedPath !== 'function') return null;
        if (rawVFS && typeof rawVFS.isProviderPath === 'function' && rawVFS.isProviderPath(path)) {
            return null;
        }
        return window.storageE2EE.isProtectedPath(path) ? window.storageE2EE : null;
    }

    // --- Secure operations ---

    /**
     * Secure write: compress → encrypt → store at opaque path with encrypted name.
     */
    function secureWrite(path, content, appId, mimeType, options) {
        var protectedStorage = getProtectedStorage(path);
        if (protectedStorage && typeof protectedStorage.write === 'function') {
            return protectedStorage.write(path, content, appId, mimeType, options);
        }
        return window.vaultManager.getVaultForPath(path).then(function (vault) {
            if (!vault) {
                // Not in a vault → pass through directly
                return rawVFS.write(path, content, appId, mimeType, options);
            }

            if (!window.vaultManager.isUnlocked(vault.id)) {
                return Promise.reject(new Error('Vault is locked: ' + vault.name));
            }

            // Viewer role cannot write to shared vaults
            var role = window.vaultManager.getVaultRole(vault);
            if (role === 'viewer') {
                return Promise.reject(new Error('Read-only access: you are a viewer on this vault'));
            }

            var normalizedPath = normalizePath(path);
            var parts = extractVaultRelative(normalizedPath, vault.dirPath);
            if (!parts) return Promise.reject(new Error('Path not inside vault'));

            var originalData = toUint8Array(content);
            var originalSize = originalData.length;
            var compression = 'none';
            var processedData = originalData;
            var policy = vault.defaultPolicy || { encryption: 'e2ee', compression: 'auto' };

            // Step 1: Compute opaque ID and check for existing entry
            return window.vaultCrypto.generateOpaqueId(vault.id, normalizedPath).then(function (opaqueId) {
                return rawVFS.getWrappedKey(opaqueId).then(function (existingKey) {
                    var storagePath = existingKey ? existingKey.storagePath :
                        window.vaultCrypto.generateStoragePath(vault.id);

                    // Version: save old encrypted data before overwrite
                    var versionPromise = Promise.resolve();
                    if (existingKey && rawVFS.getMaxVersions() > 0) {
                        versionPromise = rawVFS.read(existingKey.storagePath).then(function (oldResult) {
                            if (oldResult && oldResult.data) {
                                return rawVFS.saveVersion(normalizedPath, oldResult.data, {
                                    size: existingKey.size || 0,
                                    mimeType: existingKey.mimeType || 'application/octet-stream',
                                    encryption: 'e2ee',
                                    vaultId: vault.id,
                                    wrappedDEK: existingKey.wrappedDEK,
                                    dekIV: existingKey.dekIV,
                                    contentIV: existingKey.contentIV,
                                    compression: existingKey.compression,
                                    originalSize: existingKey.originalSize
                                });
                            }
                        }).catch(function () { /* version save failure should not block write */ });
                    }

                    return versionPromise.then(function () {

                    // Step 2: Hash for integrity
                    return window.vaultCrypto.sha256(originalData).then(function (contentHash) {

                        // Step 3: Compress if beneficial
                        var compressPromise;
                        if (policy.compression === 'auto' && shouldCompress(mimeType, originalSize)) {
                            compressPromise = tryCompress(originalData);
                        } else {
                            compressPromise = Promise.resolve(null);
                        }

                        return compressPromise.then(function (compressed) {
                            if (compressed) {
                                processedData = compressed;
                                compression = 'brotli';
                            }

                            var vmk = window.vaultManager.getVMK(vault.id);
                            if (!vmk) return Promise.reject(new Error('VMK not available'));

                            // Step 4: Generate DEK and encrypt content
                            var dek = window.vaultCrypto.generateRawKey();

                            return window.vaultCrypto.encrypt(processedData, dek).then(function (encrypted) {
                                return crypto.subtle.importKey(
                                    'raw', vmk, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']
                                ).then(function (vmkKey) {
                                    return window.vaultCrypto.wrapKey(dek, vmkKey);
                                }).then(function (wrappedDEK) {
                                    // Step 5: Encrypt file name and parent with VMK
                                    return Promise.all([
                                        window.vaultCrypto.encryptName(parts.fileName, vmk),
                                        window.vaultCrypto.encryptName(parts.relativeParent, vmk)
                                    ]).then(function (nameResults) {
                                        window.vaultCrypto.zeroKey(dek);

                                        var now = Date.now();
                                        var keyRecord = {
                                            id: opaqueId,
                                            vaultId: vault.id,
                                            storagePath: storagePath,
                                            encryptedName: nameResults[0].ciphertext,
                                            nameIV: nameResults[0].iv,
                                            encryptedParent: nameResults[1].ciphertext,
                                            parentIV: nameResults[1].iv,
                                            wrappedDEK: wrappedDEK.wrapped,
                                            dekIV: wrappedDEK.iv,
                                            contentIV: encrypted.iv,
                                            size: encrypted.ciphertext.byteLength || 0,
                                            originalSize: originalSize,
                                            mimeType: mimeType || 'application/octet-stream',
                                            created: existingKey ? (existingKey.created || now) : now,
                                            modified: now,
                                            compression: compression,
                                            contentHash: contentHash,
                                            isDir: false
                                        };

                                        // Step 6: Atomic write — key, blob, and metadata in one IDB transaction
                                        // Prevents keyRecord/blob desync if individual transactions would fail
                                        return rawVFS.writeVaultAtomic(
                                            storagePath, encrypted.ciphertext, appId, mimeType,
                                            keyRecord,
                                            { vaultId: vault.id, encryption: 'e2ee', compression: compression, contentHash: contentHash, originalSize: originalSize }
                                        ).then(function () {
                                            // Trigger auto-sync
                                            if (window.autoSync) window.autoSync.onVfsWrite(vault.id, opaqueId);
                                            return keyRecord;
                                        });
                                    });
                                });
                            });
                        });
                    });
                    });
                });
            });
        });
    }

    /**
     * Secure read: lookup opaque path → load → decrypt → decompress → return.
     */
    function secureRead(path, options) {
        var protectedStorage = getProtectedStorage(path);
        if (protectedStorage && typeof protectedStorage.read === 'function') {
            return protectedStorage.read(path, options);
        }
        return window.vaultManager.getVaultForPath(path).then(function (vault) {
            if (!vault) {
                // Not in a vault → read directly from rawVFS
                return rawVFS.read(path, options);
            }

            if (!window.vaultManager.isUnlocked(vault.id)) {
                return Promise.reject(new Error('Vault is locked'));
            }

            var normalizedPath = normalizePath(path);

            // Compute opaque ID to find the wrapped_key entry
            return window.vaultCrypto.generateOpaqueId(vault.id, normalizedPath).then(function (opaqueId) {
                return rawVFS.getWrappedKey(opaqueId).then(function (keyRecord) {
                    if (!keyRecord) {
                        return Promise.reject(new Error('File not found in vault: ' + path));
                    }
                    var maxReadBytes = Math.floor(Number(options && options.maxBytes) || 0);
                    var originalSize = Math.floor(Number(keyRecord.originalSize) || 0);
                    if (maxReadBytes > 0 && (originalSize <= 0 || originalSize > maxReadBytes)) {
                        return Promise.reject(new Error(originalSize > maxReadBytes
                            ? 'File exceeds the allowed in-memory read limit'
                            : 'File size is unknown; memory read blocked'));
                    }

                    // Read blob from the opaque storage path
                    return rawVFS.read(keyRecord.storagePath, options).then(function (result) {
                        var data = result.data;
                        var vmk = window.vaultManager.getVMK(keyRecord.vaultId);
                        if (!vmk) return Promise.reject(new Error('VMK not available'));

                        // Unwrap DEK and decrypt
                        return crypto.subtle.importKey(
                            'raw', vmk, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']
                        ).then(function (vmkKey) {
                            return window.vaultCrypto.unwrapKey(keyRecord.wrappedDEK, vmkKey, keyRecord.dekIV);
                        }).then(function (dek) {
                            var cipherData = data instanceof ArrayBuffer ? data :
                                (data instanceof Uint8Array ?
                                    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data);

                            return window.vaultCrypto.decrypt(cipherData, dek, keyRecord.contentIV).then(function (plainData) {
                                window.vaultCrypto.zeroKey(dek);

                                // Build enriched metadata from keyRecord
                                var enrichedMeta = Object.assign({}, result.metadata, {
                                    originalSize: keyRecord.originalSize,
                                    mimeType: keyRecord.mimeType,
                                    compression: keyRecord.compression
                                });

                                // Decompress if needed
                                if (keyRecord.compression === 'brotli') {
                                    return decompress(plainData).then(function (decompressed) {
                                        return { metadata: enrichedMeta, data: toOriginalType(decompressed, keyRecord.mimeType) };
                                    });
                                }
                                return { metadata: enrichedMeta, data: toOriginalType(plainData, keyRecord.mimeType) };
                            });
                        });
                    });
                });
            });
        });
    }

    /**
     * Secure list: decrypt names from wrapped_keys for vault directories,
     * or pass through to rawVFS.list() for non-vault paths (filtering _ev/).
     */
    function secureList(dirPath) {
        var normalized = dirPath ? normalizePath(dirPath) : '';
        var protectedStorage = getProtectedStorage(normalized);
        if (protectedStorage && typeof protectedStorage.list === 'function') {
            return protectedStorage.list(normalized);
        }

        return window.vaultManager.getVaultForPath(normalized).then(function (vault) {
            if (!vault) {
                // Not inside a vault — pass through, but filter out _ev/ entries
                return rawVFS.list(normalized).then(function (entries) {
                    return entries.filter(function (e) {
                        return e.name.indexOf('_ev') !== 0;
                    });
                });
            }

            // Inside a vault — check if unlocked
            if (!window.vaultManager.isUnlocked(vault.id)) {
                // Locked vault → return empty (file manager handles lock prompt)
                return [];
            }

            var vaultDir = normalizePath(vault.dirPath);
            // Compute relative directory within the vault
            var relativeDir = '';
            if (normalized.length > vaultDir.length) {
                relativeDir = normalized.substring(vaultDir.length + 1);
            }

            var vmk = window.vaultManager.getVMK(vault.id);
            if (!vmk) return [];

            // Get all wrapped_keys for this vault and decrypt names
            return rawVFS.getWrappedKeysForVault(vault.id).then(function (keys) {
                if (!keys || keys.length === 0) return [];

                // Decrypt all names and parents in parallel
                // Filter out trashed vault files before decryption
                var activeKeys = keys.filter(function (k) { return !k.trashedAt; });
                var decryptPromises = activeKeys.map(function (k) {
                    return Promise.all([
                        window.vaultCrypto.decryptName(k.encryptedName, vmk, k.nameIV),
                        window.vaultCrypto.decryptName(k.encryptedParent, vmk, k.parentIV)
                    ]).then(function (results) {
                        return {
                            keyRecord: k,
                            decryptedName: results[0],
                            decryptedParent: results[1]
                        };
                    }).catch(function () {
                        return null; // Skip entries that fail to decrypt
                    });
                });

                return Promise.all(decryptPromises).then(function (decrypted) {
                    var entries = [];
                    var childDirs = {};

                    for (var i = 0; i < decrypted.length; i++) {
                        var d = decrypted[i];
                        if (!d) continue;

                        if (d.decryptedParent === relativeDir) {
                            // Direct child file of this directory
                            var k = d.keyRecord;
                            entries.push({
                                name: d.decryptedName,
                                path: vaultDir + '/' + (relativeDir ? relativeDir + '/' : '') + d.decryptedName,
                                size: k.originalSize || k.size || 0,
                                mimeType: k.mimeType || '',
                                isDir: false,
                                created: k.created,
                                modified: k.modified,
                                appId: 'system',
                                owner: 'user',
                                group: 'users',
                                mode: 0o644,
                                perms: rawVFS.modeToPerms(0o644, false),
                                encryption: 'e2ee',
                                compression: k.compression || null,
                                originalSize: k.originalSize || null,
                                vaultId: vault.id
                            });
                        } else if (relativeDir === '' ?
                            d.decryptedParent.indexOf('/') === -1 && d.decryptedParent !== '' :
                            d.decryptedParent.indexOf(relativeDir + '/') === 0) {
                            // Entry is in a deeper subdirectory — collect immediate child dir name
                            var remaining = relativeDir === '' ?
                                d.decryptedParent :
                                d.decryptedParent.substring(relativeDir.length + 1);
                            var slashIdx = remaining.indexOf('/');
                            var immediateChild = slashIdx >= 0 ? remaining.substring(0, slashIdx) : remaining;
                            if (immediateChild && !childDirs[immediateChild]) {
                                childDirs[immediateChild] = true;
                            }
                        }
                    }

                    // Add subdirectory entries
                    var dirNames = Object.keys(childDirs);
                    for (var j = 0; j < dirNames.length; j++) {
                        entries.push({
                            name: dirNames[j],
                            path: vaultDir + '/' + (relativeDir ? relativeDir + '/' : '') + dirNames[j],
                            size: 0,
                            mimeType: '',
                            isDir: true,
                            created: Date.now(),
                            modified: Date.now(),
                            appId: 'system',
                            owner: 'user',
                            group: 'users',
                            mode: 0o755,
                            perms: rawVFS.modeToPerms(0o755, true),
                            encryption: 'e2ee',
                            compression: null,
                            originalSize: null,
                            vaultId: vault.id
                        });
                    }

                    return entries;
                });
            });
        });
    }

    /**
     * Secure delete: soft-delete for VFS files, vault-aware.
     * Vault files: mark wrapped_key with trashedAt, soft-delete the opaque blob.
     * Non-vault: delegate to rawVFS.softDelete().
     */
    function secureDelete(path, options) {
        var protectedStorage = getProtectedStorage(path);
        if (protectedStorage && typeof protectedStorage.deleteFile === 'function') {
            return protectedStorage.deleteFile(path, options);
        }
        if (rawVFS && typeof rawVFS.isProviderPath === 'function' && rawVFS.isProviderPath(path) &&
            typeof rawVFS.deleteFile === 'function') {
            return rawVFS.deleteFile(path, options);
        }
        return window.vaultManager.getVaultForPath(path).then(function (vault) {
            if (!vault) {
                // Not in a vault → soft-delete
                return rawVFS.softDelete(path, options);
            }

            // Viewer role cannot delete from shared vaults
            var role = window.vaultManager.getVaultRole(vault);
            if (role === 'viewer') {
                return Promise.reject(new Error('Read-only access: you are a viewer on this vault'));
            }

            var normalizedPath = normalizePath(path);

            return window.vaultCrypto.generateOpaqueId(vault.id, normalizedPath).then(function (opaqueId) {
                return rawVFS.getWrappedKey(opaqueId).then(function (keyRecord) {
                    if (!keyRecord) {
                        return rawVFS.softDelete(path, options);
                    }

                    var now = Date.now();
                    // Mark the wrapped_key entry as trashed (keep it so we can restore)
                    keyRecord.trashedAt = now;
                    keyRecord.trashedFrom = normalizedPath;

                    return rawVFS.putWrappedKey(keyRecord).then(function () {
                        // Soft-delete the opaque blob+metadata
                        return rawVFS.softDelete(keyRecord.storagePath).catch(function () {
                            // OK if blob path doesn't exist in metadata store
                        }).then(function () {
                            // Trigger auto-sync
                            if (window.autoSync) window.autoSync.onVfsDelete(vault.id, opaqueId);
                        });
                    });
                });
            });
        });
    }

    /**
     * Hard delete: permanently remove file and all traces.
     * Used by empty-trash and permanent delete.
     */
    function secureDeletePermanently(path, options) {
        var protectedStorage = getProtectedStorage(path);
        if (protectedStorage && typeof protectedStorage.deletePermanently === 'function') {
            return protectedStorage.deletePermanently(path, options);
        }
        if (rawVFS && typeof rawVFS.isProviderPath === 'function' && rawVFS.isProviderPath(path) &&
            typeof rawVFS.deleteFile === 'function') {
            return rawVFS.deleteFile(path, options);
        }
        return window.vaultManager.getVaultForPath(path).then(function (vault) {
            if (!vault) {
                return rawVFS.deletePermanently(path, options);
            }

            var normalizedPath = normalizePath(path);

            return window.vaultCrypto.generateOpaqueId(vault.id, normalizedPath).then(function (opaqueId) {
                return rawVFS.getWrappedKey(opaqueId).then(function (keyRecord) {
                    if (!keyRecord) {
                        return rawVFS.deletePermanently(path, options);
                    }

                    // Delete the opaque blob
                    return rawVFS.deletePermanently(keyRecord.storagePath).catch(function () {
                        // OK if already gone
                    }).then(function () {
                        // Delete the wrapped key entry
                        return rawVFS.deleteWrappedKey(opaqueId);
                    });
                });
            });
        });
    }

    /**
     * Restore a vault file from trash: restore wrapped_key and opaque blob.
     */
    function secureRestoreFromTrash(path, options) {
        return window.vaultManager.getVaultForPath(path).then(function (vault) {
            if (!vault) {
                // Non-vault file: the trash path is in rawVFS trash
                return rawVFS.restoreFromTrash(path, options);
            }

            var normalizedPath = normalizePath(path);

            // For vault files, find the wrapped_key with matching trashedFrom
            return rawVFS.getWrappedKeysForVault(vault.id).then(function (keys) {
                var trashedKey = null;
                for (var i = 0; i < keys.length; i++) {
                    if (keys[i].trashedFrom === normalizedPath) {
                        trashedKey = keys[i];
                        break;
                    }
                }
                if (!trashedKey) {
                    return Promise.reject(new Error('Trashed vault file not found'));
                }

                // Restore the wrapped key
                delete trashedKey.trashedAt;
                delete trashedKey.trashedFrom;
                return rawVFS.putWrappedKey(trashedKey).then(function () {
                    // Restore the opaque blob from rawVFS trash
                    return rawVFS.listTrash().then(function (trashEntries) {
                        // Find the blob that matches the storage path
                        for (var j = 0; j < trashEntries.length; j++) {
                            if (trashEntries[j].trashedFrom === trashedKey.storagePath) {
                                return rawVFS.restoreFromTrash(trashEntries[j].path);
                            }
                        }
                        // Blob may not have been in trash (e.g., direct key trash)
                        return true;
                    });
                });
            });
        });
    }

    /**
     * Secure mkdir: no-op for vault subdirectories (they're implicit from wrapped_keys).
     * Pass through for non-vault paths.
     */
    function secureMkdir(path, appId, options) {
        var protectedStorage = getProtectedStorage(path);
        if (protectedStorage && typeof protectedStorage.mkdir === 'function') {
            return protectedStorage.mkdir(path, appId, options);
        }
        return window.vaultManager.getVaultForPath(path).then(function (vault) {
            if (!vault) {
                return rawVFS.mkdir(path, appId, options);
            }
            // If this is the vault root directory itself, create the real dir marker
            // (needed so rawVFS.list on the parent shows it)
            var normalized = path.replace(/\\/g, '/').replace(/\/+/g, '/');
            if (normalized.charAt(0) === '/') normalized = normalized.substring(1);
            if (normalized === vault.dirPath) {
                return rawVFS.mkdir(path, appId, options);
            }
            // Vault subdirectories are virtual — no-op
            return Promise.resolve(true);
        });
    }

    /**
     * Secure list trash: includes both non-vault trashed files and trashed vault files.
     * For vault files, decrypts names from wrapped_keys that have trashedAt set.
     */
    function secureListTrash() {
        // Get non-vault trashed items from rawVFS
        return rawVFS.listTrash().then(function (rawTrash) {
            // Filter out opaque paths (vault blobs) — they'll be listed via wrapped_keys
            var plainTrash = rawTrash.filter(function (e) {
                return !e.trashedFrom || e.trashedFrom.indexOf('_ev/') !== 0;
            });

            // Get trashed vault files from all unlocked vaults
            return rawVFS.listVaults().then(function (vaults) {
                var vaultPromises = [];
                for (var i = 0; i < vaults.length; i++) {
                    var v = vaults[i];
                    if (!window.vaultManager.isUnlocked(v.id)) continue;

                    vaultPromises.push((function (vault) {
                        var vmk = window.vaultManager.getVMK(vault.id);
                        if (!vmk) return Promise.resolve([]);

                        return rawVFS.getWrappedKeysForVault(vault.id).then(function (keys) {
                            var trashedKeys = keys.filter(function (k) { return !!k.trashedAt; });
                            if (trashedKeys.length === 0) return [];

                            return Promise.all(trashedKeys.map(function (k) {
                                return window.vaultCrypto.decryptName(k.encryptedName, vmk, k.nameIV)
                                    .then(function (decName) {
                                        return {
                                            name: decName,
                                            path: k.trashedFrom || k.id,
                                            size: k.originalSize || k.size || 0,
                                            mimeType: k.mimeType || '',
                                            isDir: false,
                                            created: k.created,
                                            modified: k.modified,
                                            trashedAt: k.trashedAt,
                                            trashedFrom: k.trashedFrom,
                                            owner: 'user',
                                            group: 'users',
                                            mode: 0o644,
                                            perms: rawVFS.modeToPerms(0o644, false),
                                            encryption: 'e2ee',
                                            vaultId: vault.id,
                                            _wrappedKeyId: k.id
                                        };
                                    }).catch(function () { return null; });
                            })).then(function (results) {
                                return results.filter(function (r) { return r !== null; });
                            });
                        }).catch(function () { return []; });
                    })(v));
                }

                return Promise.all(vaultPromises).then(function (vaultResults) {
                    var allTrash = plainTrash;
                    for (var j = 0; j < vaultResults.length; j++) {
                        allTrash = allTrash.concat(vaultResults[j]);
                    }
                    // Sort by trashedAt descending
                    allTrash.sort(function (a, b) { return (b.trashedAt || 0) - (a.trashedAt || 0); });
                    return allTrash;
                });
            });
        });
    }

    /**
     * Secure empty trash: empty both rawVFS trash and trashed vault wrapped_keys.
     */
    function secureEmptyTrash() {
        // Empty raw trash
        return rawVFS.emptyTrash().then(function (rawCount) {
            // Also permanently delete trashed wrapped_keys
            return rawVFS.listVaults().then(function (vaults) {
                var total = rawCount;
                var delPromises = [];
                for (var i = 0; i < vaults.length; i++) {
                    delPromises.push((function (vaultId) {
                        return rawVFS.getWrappedKeysForVault(vaultId).then(function (keys) {
                            var trashed = keys.filter(function (k) { return !!k.trashedAt; });
                            var deleteOps = trashed.map(function (k) {
                                total++;
                                // Delete opaque blob permanently
                                return rawVFS.deletePermanently(k.storagePath).catch(function () {}).then(function () {
                                    return rawVFS.deleteWrappedKey(k.id);
                                });
                            });
                            return Promise.all(deleteOps);
                        });
                    })(vaults[i].id));
                }
                return Promise.all(delPromises).then(function () { return total; });
            });
        });
    }

    /**
     * Secure trash stats: combined stats from rawVFS trash + trashed vault keys.
     */
    function secureGetTrashStats() {
        return rawVFS.getTrashStats().then(function (rawStats) {
            return rawVFS.listVaults().then(function (vaults) {
                var vaultCount = 0;
                var vaultSize = 0;
                var promises = vaults.map(function (v) {
                    return rawVFS.getWrappedKeysForVault(v.id).then(function (keys) {
                        for (var i = 0; i < keys.length; i++) {
                            if (keys[i].trashedAt) {
                                vaultCount++;
                                vaultSize += keys[i].originalSize || keys[i].size || 0;
                            }
                        }
                    });
                });
                return Promise.all(promises).then(function () {
                    return {
                        count: rawStats.count + vaultCount,
                        totalSize: rawStats.totalSize + vaultSize
                    };
                });
            });
        });
    }

    function secureReadBlob(path) {
        var protectedStorage = getProtectedStorage(path);
        if (protectedStorage && typeof protectedStorage.readBlob === 'function') {
            return protectedStorage.readBlob(path);
        }
        return secureRead(path).then(function (result) {
            var mimeType = result && result.metadata && result.metadata.mimeType
                ? result.metadata.mimeType
                : 'application/octet-stream';
            var blob;
            if (result && result.data instanceof Blob) {
                blob = result.data;
            } else if (result && typeof result.data === 'string') {
                blob = new Blob([result.data], { type: mimeType });
            } else if (result && result.data instanceof ArrayBuffer) {
                blob = new Blob([result.data], { type: mimeType });
            } else if (result && result.data instanceof Uint8Array) {
                blob = new Blob([result.data], { type: mimeType });
            } else {
                blob = new Blob([], { type: mimeType });
            }
            return {
                metadata: result ? result.metadata : null,
                blob: blob
            };
        });
    }

    function secureGetMetadata(path) {
        var protectedStorage = getProtectedStorage(path);
        if (protectedStorage && typeof protectedStorage.getMetadata === 'function') {
            return protectedStorage.getMetadata(path);
        }
        return window.vaultManager.getVaultForPath(path).then(function (vault) {
            if (!vault) return rawVFS.getMetadata(path);
            if (normalizePath(path) === normalizePath(vault.dirPath)) {
                return rawVFS.getMetadata(path);
            }
            return secureList(normalizePath(path).split('/').slice(0, -1).join('/')).then(function (entries) {
                var normalized = normalizePath(path);
                for (var i = 0; i < entries.length; i++) {
                    if (normalizePath(entries[i].path) === normalized) return entries[i];
                }
                return null;
            });
        });
    }

    function secureUpdateMetadata(path, updates) {
        var protectedStorage = getProtectedStorage(path);
        if (protectedStorage && typeof protectedStorage.updateMetadata === 'function') {
            return protectedStorage.updateMetadata(path, updates);
        }
        return rawVFS.updateMetadata(path, updates);
    }

    function secureGetDirectUrl(path) {
        if (getProtectedStorage(path)) return null;
        var normalized = normalizePath(path);
        if (normalized.indexOf('Vaults/') === 0) return null;
        if (typeof rawVFS.getDirectUrl === 'function') return rawVFS.getDirectUrl(path);
        return null;
    }

    // --- Replace window.virtualFS ---

    window.virtualFS = {
        // Wrapped operations (encrypt/decrypt transparently)
        read: secureRead,
        readBlob: secureReadBlob,
        write: secureWrite,
        writeContentReference: rawVFS.writeContentReference,
        deleteFile: secureDelete,
        list: secureList,
        mkdir: secureMkdir,

        // Pass-through operations (no encryption needed)
        quota: rawVFS.quota,
        getUsageForApp: rawVFS.getUsageForApp,
        chmod: rawVFS.chmod,
        chown: rawVFS.chown,
        chgrp: rawVFS.chgrp,
        modeToPerms: rawVFS.modeToPerms,
        _openDB: rawVFS._openDB,
        contentStore: rawVFS.contentStore,

        // v4 vault/key operations (pass-through)
        getVault: rawVFS.getVault,
        putVault: rawVFS.putVault,
        deleteVaultRecord: rawVFS.deleteVaultRecord,
        listVaults: rawVFS.listVaults,
        getWrappedKey: rawVFS.getWrappedKey,
        getWrappedKeyByStorage: rawVFS.getWrappedKeyByStorage,
        putWrappedKey: rawVFS.putWrappedKey,
        deleteWrappedKey: rawVFS.deleteWrappedKey,
        getWrappedKeysForVault: rawVFS.getWrappedKeysForVault,
        deleteWrappedKeysByVault: rawVFS.deleteWrappedKeysByVault,
        getAllBlobsForPrefix: rawVFS.getAllBlobsForPrefix,
        getAllMetadataForPrefix: rawVFS.getAllMetadataForPrefix,
        getMetadata: secureGetMetadata,
        getDirectUrl: secureGetDirectUrl,
        updateMetadata: secureUpdateMetadata,

        // v5: trash operations (vault-aware)
        softDelete: secureDelete,
        restoreFromTrash: secureRestoreFromTrash,
        listTrash: secureListTrash,
        emptyTrash: secureEmptyTrash,
        getTrashStats: secureGetTrashStats,
        autoPurgeTrash: rawVFS.autoPurgeTrash,
        deletePermanently: secureDeletePermanently,
        TRASH_DIR: rawVFS.TRASH_DIR,

        // v5: versioning operations (pass-through, vault versioning handled at this layer)
        saveVersion: rawVFS.saveVersion,
        getVersions: rawVFS.getVersions,
        restoreVersion: rawVFS.restoreVersion,
        deleteVersion: rawVFS.deleteVersion,
        deleteAllVersions: rawVFS.deleteAllVersions,
        getMaxVersions: rawVFS.getMaxVersions,
        setMaxVersions: rawVFS.setMaxVersions,

        // v5: sync queue operations (pass-through)
        enqueueSyncOp: rawVFS.enqueueSyncOp,
        getSyncQueue: rawVFS.getSyncQueue,
        updateSyncQueueEntry: rawVFS.updateSyncQueueEntry,
        clearSyncQueue: rawVFS.clearSyncQueue,
        getSyncQueueStats: rawVFS.getSyncQueueStats,
        enqueueMirrorSyncDir: rawVFS.enqueueMirrorSyncDir,
        getMirrorSyncQueue: rawVFS.getMirrorSyncQueue,
        updateMirrorSyncQueueEntry: rawVFS.updateMirrorSyncQueueEntry,
        clearMirrorSyncQueue: rawVFS.clearMirrorSyncQueue,
        getMirrorSyncQueueStats: rawVFS.getMirrorSyncQueueStats,

        // v5: permission helpers (pass-through)
        checkPermission: rawVFS.checkPermission,
        getCurrentUser: rawVFS.getCurrentUser,
        isRoot: rawVFS.isRoot,
        registerProvider: rawVFS.registerProvider,
        unregisterProvider: rawVFS.unregisterProvider,
        isProviderPath: rawVFS.isProviderPath,
        raw: rawVFS.raw || rawVFS,

        // Escape hatch for vault-manager internals
        _raw: rawVFS
    };
})();
