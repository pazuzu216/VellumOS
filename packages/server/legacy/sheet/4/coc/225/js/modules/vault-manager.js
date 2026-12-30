/**
 * vault-manager.js — Vault lifecycle management.
 * Manages encrypted vaults (workspaces) under Vaults/ prefix in VFS.
 *
 * Key hierarchy:
 *   Password → Argon2id(password, salt) → KEK (in memory only)
 *       → AES-256-GCM-Wrap(VMK) → stored in IDB 'vaults' store
 *           → AES-256-GCM-Wrap(DEK) → stored in IDB 'wrapped_keys' store
 *               → AES-256-GCM(plaintext, DEK) → ciphertext in IDB 'blobs' store
 *
 * Exposes window.vaultManager:
 *   createVault(name, password) → Promise<{vaultId, recoveryKey}>
 *   unlockVaults(password)      → Promise<boolean>
 *   lockVaults()
 *   isUnlocked(vaultId?)        → boolean
 *   isAnyVaultConfigured()      → Promise<boolean>
 *   changePassword(oldPw, newPw) → Promise<boolean>
 *   unlockWithRecovery(recoveryKey) → Promise<boolean>
 *   listVaults()                → Promise<Array>
 *   deleteVault(vaultId, password) → Promise
 *   getVMK(vaultId)             → Uint8Array|null
 *   getVaultForPath(path)       → Promise<vault|null>
 */
(function () {
    'use strict';

    // In-memory state — never persisted
    var _unlockedVMKs = {};   // vaultId → Uint8Array(32)
    var _kek = null;          // CryptoKey (AES-GCM)
    var _autoUnlockPromise = null;

    var GLOBAL_KDF_ID = '_global_kdf';
    var VAULT_DIR_PREFIX = 'Vaults/';
    var VFS_APP_ID = 'system';

    function isVisibleVaultRecord(record) {
        if (!record || record.id === GLOBAL_KDF_ID) return false;
        return !record.kind || record.kind === 'vault';
    }

    // --- Recovery key helpers ---

    /**
     * Generate a 128-bit recovery key, formatted as XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
     * @returns {string}
     */
    function generateRecoveryKey() {
        var bytes = crypto.getRandomValues(new Uint8Array(16));
        var hex = '';
        for (var i = 0; i < bytes.length; i++) {
            hex += ('0' + bytes[i].toString(16)).slice(-2);
        }
        // Format as 8 groups of 4 hex chars
        return hex.toUpperCase().match(/.{4}/g).join('-');
    }

    /**
     * Derive a KEK from a recovery key (treat it as a password with its own salt).
     * We use SHA-256 of the recovery key as the "password" and the vault's recovery salt.
     */
    function deriveRecoveryKEK(recoveryKey, salt, params) {
        // Normalize: remove dashes, lowercase
        var clean = recoveryKey.replace(/-/g, '').toLowerCase();
        return window.vaultCrypto.deriveKEK(clean, salt, params);
    }

    // --- Global KDF config ---

    /**
     * Get or create the global KDF config (shared salt + params for all vaults).
     * Stored as a special record in the vaults store with id: '_global_kdf'.
     */
    function getGlobalKDF() {
        return window.virtualFS.getVault(GLOBAL_KDF_ID).then(function (record) {
            if (record) return record;
            // Create default
            var config = {
                id: GLOBAL_KDF_ID,
                salt: window.vaultCrypto.generateSalt(),
                params: { timeCost: 3, memoryCost: 65536, parallelism: 1 }
            };
            return window.virtualFS.putVault(config).then(function () {
                return config;
            });
        });
    }

    // --- Public API ---

    /**
     * Create a new encrypted vault.
     * @param {string} name  Human-readable vault name
     * @param {string} password  Master password
     * @returns {Promise<{vaultId: string, recoveryKey: string}>}
     */
    function createVault(name, password) {
        var vaultId = 'vault_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
        var dirPath = VAULT_DIR_PREFIX + name;
        var vmkRaw = window.vaultCrypto.generateRawKey();
        var recoveryKey = generateRecoveryKey();
        var recoverySalt = window.vaultCrypto.generateSalt();
        var globalKDF;

        // Check for duplicate vault name
        return window.virtualFS.listVaults().then(function (vaults) {
            var dup = vaults.some(function (v) { return isVisibleVaultRecord(v) && v.dirPath === dirPath; });
            if (dup) return Promise.reject(new Error('A vault named "' + name + '" already exists'));
            return getGlobalKDF();
        }).then(function (gkdf) {
            globalKDF = gkdf;

            // Derive KEK from password (or reuse existing)
            if (_kek) return _kek;
            return window.vaultCrypto.deriveKEK(password, gkdf.salt, gkdf.params);
        }).then(function (kek) {
            _kek = kek;

            // Wrap VMK with password KEK
            return window.vaultCrypto.wrapKey(vmkRaw, kek);
        }).then(function (passwordWrapped) {
            // Derive recovery KEK and wrap VMK
            return deriveRecoveryKEK(recoveryKey, recoverySalt, globalKDF.params).then(function (recoveryKEK) {
                return window.vaultCrypto.wrapKey(vmkRaw, recoveryKEK).then(function (recoveryWrapped) {
                    return { passwordWrapped: passwordWrapped, recoveryWrapped: recoveryWrapped };
                });
            });
        }).then(function (wraps) {
            // Hash recovery key for later verification
            return window.vaultCrypto.sha256(recoveryKey.replace(/-/g, '').toLowerCase()).then(function (hash) {
                var vault = {
                    id: vaultId,
                    name: name,
                    dirPath: dirPath,
                    created: Date.now(),
                    modified: Date.now(),
                    wrappedVMK: wraps.passwordWrapped.wrapped,
                    vmkIV: wraps.passwordWrapped.iv,
                    recoverySalt: recoverySalt,
                    recoveryWrappedVMK: wraps.recoveryWrapped.wrapped,
                    recoveryIV: wraps.recoveryWrapped.iv,
                    recoveryKeyHash: hash,
                    defaultPolicy: { encryption: 'e2ee', compression: 'auto' }
                };
                return window.virtualFS.putVault(vault);
            });
        }).then(function () {
            // Create parent Vaults/ dir (idempotent — put won't fail if it exists)
            return window.virtualFS.mkdir(VAULT_DIR_PREFIX.replace(/\/$/, ''), VFS_APP_ID);
        }).then(function () {
            return window.virtualFS.mkdir(dirPath, VFS_APP_ID);
        }).then(function () {
            _unlockedVMKs[vaultId] = vmkRaw;
            return { vaultId: vaultId, recoveryKey: recoveryKey };
        });
    }

    /**
     * Unlock all vaults using the master password.
     * Derives KEK, then unwraps each vault's VMK.
     * @param {string} password
     * @returns {Promise<boolean>}  true if at least one vault unlocked
     */
    function unlockVaults(password) {
        return getGlobalKDF().then(function (globalKDF) {
            return window.vaultCrypto.deriveKEK(password, globalKDF.salt, globalKDF.params);
        }).then(function (kek) {
            return window.virtualFS.listVaults().then(function (vaults) {
                // Filter out the global KDF config record
                var realVaults = vaults.filter(function (v) { return isVisibleVaultRecord(v); });
                if (realVaults.length === 0) return false;

                var promises = realVaults.map(function (vault) {
                    return window.vaultCrypto.unwrapKey(vault.wrappedVMK, kek, vault.vmkIV)
                        .then(function (vmk) {
                            _unlockedVMKs[vault.id] = vmk;
                            return true;
                        })
                        .catch(function () {
                            return false; // wrong password for this vault
                        });
                });

                return Promise.all(promises).then(function (results) {
                    var anyUnlocked = results.some(function (r) { return r; });
                    if (anyUnlocked) {
                        _kek = kek;
                        // Build search index after vault unlock (fire-and-forget)
                        if (window.vfsSearch && typeof window.vfsSearch.buildIndex === 'function') {
                            setTimeout(function () { window.vfsSearch.buildIndex().catch(function () {}); }, 500);
                        }
                    }
                    return anyUnlocked;
                });
            });
        });
    }

    /**
     * Lock all vaults — zero VMKs, clear KEK.
     */
    function lockVaults() {
        var ids = Object.keys(_unlockedVMKs);
        for (var i = 0; i < ids.length; i++) {
            window.vaultCrypto.zeroKey(_unlockedVMKs[ids[i]]);
        }
        _unlockedVMKs = {};
        _kek = null;
        // Clear search index on lock
        if (window.vfsSearch && typeof window.vfsSearch.clearIndex === 'function') {
            window.vfsSearch.clearIndex();
        }
    }

    /**
     * Check if a vault (or any vault) is unlocked.
     * @param {string} [vaultId]  If omitted, checks if any vault is unlocked
     * @returns {boolean}
     */
    function isUnlocked(vaultId) {
        if (vaultId) return !!_unlockedVMKs[vaultId];
        return Object.keys(_unlockedVMKs).length > 0;
    }

    /**
     * Check if any vault has been configured.
     * @returns {Promise<boolean>}
     */
    function isAnyVaultConfigured() {
        return window.virtualFS.listVaults().then(function (vaults) {
            return vaults.some(function (v) { return isVisibleVaultRecord(v); });
        });
    }

    /**
     * Change master password. Re-wraps all VMKs with new KEK.
     * All vaults must be unlocked first.
     * @param {string} oldPassword
     * @param {string} newPassword
     * @returns {Promise<boolean>}
     */
    function changePassword(oldPassword, newPassword) {
        if (!isUnlocked()) {
            return Promise.reject(new Error('Vaults must be unlocked first'));
        }

        return getGlobalKDF().then(function (globalKDF) {
            // Verify old password by deriving KEK and attempting to unwrap a vault's VMK
            return window.vaultCrypto.deriveKEK(oldPassword, globalKDF.salt, globalKDF.params).then(function (oldKEK) {
                return window.virtualFS.listVaults().then(function (vaults) {
                    var realVaults = vaults.filter(function (v) { return isVisibleVaultRecord(v); });
                    if (realVaults.length === 0) return Promise.reject(new Error('No vaults found'));

                    // Try to unwrap the first vault's VMK with the old password KEK
                    var testVault = realVaults[0];
                    return window.vaultCrypto.unwrapKey(testVault.wrappedVMK, oldKEK, testVault.vmkIV).then(function () {
                        // Old password verified — now derive new KEK and re-wrap
                        var newSalt = window.vaultCrypto.generateSalt();
                        return window.vaultCrypto.deriveKEK(newPassword, newSalt, globalKDF.params).then(function (newKEK) {
                            var promises = realVaults.map(function (vault) {
                                var vmk = _unlockedVMKs[vault.id];
                                if (!vmk) return Promise.resolve();

                                return window.vaultCrypto.wrapKey(vmk, newKEK).then(function (wrapped) {
                                    vault.wrappedVMK = wrapped.wrapped;
                                    vault.vmkIV = wrapped.iv;
                                    vault.modified = Date.now();
                                    return window.virtualFS.putVault(vault);
                                });
                            });

                            return Promise.all(promises).then(function () {
                                globalKDF.salt = newSalt;
                                return window.virtualFS.putVault(globalKDF);
                            }).then(function () {
                                _kek = newKEK;
                                return true;
                            });
                        });
                    });
                });
            });
        });
    }

    /**
     * Unlock vaults using a recovery key.
     * @param {string} recoveryKey  Formatted: XXXX-XXXX-...
     * @returns {Promise<boolean>}
     */
    function unlockWithRecovery(recoveryKey) {
        var cleanKey = recoveryKey.replace(/-/g, '').toLowerCase();

        return window.vaultCrypto.sha256(cleanKey).then(function (hash) {
            return window.virtualFS.listVaults().then(function (vaults) {
                var realVaults = vaults.filter(function (v) { return isVisibleVaultRecord(v); });

                // Find vault(s) matching this recovery key
                var matchingVaults = realVaults.filter(function (v) {
                    return v.recoveryKeyHash === hash;
                });

                if (matchingVaults.length === 0) return false;

                // For each matching vault, derive recovery KEK and unwrap VMK
                var promises = matchingVaults.map(function (vault) {
                    return getGlobalKDF().then(function (globalKDF) {
                        return deriveRecoveryKEK(recoveryKey, vault.recoverySalt, globalKDF.params);
                    }).then(function (recoveryKEK) {
                        return window.vaultCrypto.unwrapKey(vault.recoveryWrappedVMK, recoveryKEK, vault.recoveryIV);
                    }).then(function (vmk) {
                        _unlockedVMKs[vault.id] = vmk;
                        return true;
                    }).catch(function () {
                        return false;
                    });
                });

                return Promise.all(promises).then(function (results) {
                    return results.some(function (r) { return r; });
                });
            });
        });
    }

    /**
     * List all vaults with their lock status.
     * @returns {Promise<Array<{id, name, dirPath, locked}>>}
     */
    function listVaultsInfo() {
        return window.virtualFS.listVaults().then(function (vaults) {
            return vaults
                .filter(function (v) { return isVisibleVaultRecord(v); })
                .map(function (v) {
                    return {
                        id: v.id,
                        name: v.name,
                        dirPath: v.dirPath,
                        locked: !_unlockedVMKs[v.id],
                        created: v.created,
                        defaultPolicy: v.defaultPolicy
                    };
                });
        });
    }

    /**
     * Delete a vault, its files, and wrapped keys.
     * Requires password confirmation.
     * @param {string} vaultId
     * @param {string} password
     * @returns {Promise}
     */
    function deleteVault(vaultId, password) {
        var vaultToDelete;
        return window.virtualFS.getVault(vaultId).then(function (vault) {
            if (!vault) return Promise.reject(new Error('Vault not found'));
            vaultToDelete = vault;
            return getGlobalKDF();
        }).then(function (globalKDF) {
            return window.vaultCrypto.deriveKEK(password, globalKDF.salt, globalKDF.params);
        }).then(function (kek) {
            return window.vaultCrypto.unwrapKey(vaultToDelete.wrappedVMK, kek, vaultToDelete.vmkIV);
        }).then(function () {
            var vault = vaultToDelete;

            // Delete all wrapped keys for this vault (bulk delete by vaultId)
            return window.virtualFS.deleteWrappedKeysByVault(vaultId).then(function () {
                // Delete all blobs and metadata at opaque paths (_ev/{vaultId}/...)
                var prefix = '_ev/' + vaultId + '/';
                return Promise.all([
                    window.virtualFS.getAllBlobsForPrefix(prefix),
                    window.virtualFS.getAllMetadataForPrefix(prefix)
                ]).then(function (results) {
                    var blobPaths = results[0].map(function (b) { return b.path; });
                    var metaPaths = results[1].map(function (m) { return m.path; });
                    var allPaths = {};
                    blobPaths.concat(metaPaths).forEach(function (p) { allPaths[p] = true; });
                    var deletes = Object.keys(allPaths).map(function (p) {
                        return window.virtualFS._raw.deleteFile(p).catch(function () {});
                    });
                    return Promise.all(deletes);
                });
            }).then(function () {
                // Delete the vault directory marker
                return window.virtualFS._raw.deleteFile(vault.dirPath).catch(function () {});
            }).then(function () {
                // Delete vault record
                return window.virtualFS.deleteVaultRecord(vaultId);
            }).then(function () {
                // Clean up in-memory state
                if (_unlockedVMKs[vaultId]) {
                    window.vaultCrypto.zeroKey(_unlockedVMKs[vaultId]);
                    delete _unlockedVMKs[vaultId];
                }
            });
        });
    }

    /**
     * Get the VMK for a vault (must be unlocked).
     * @param {string} vaultId
     * @returns {Uint8Array|null}
     */
    function getVMK(vaultId) {
        return _unlockedVMKs[vaultId] || null;
    }

    /**
     * Resolve which vault (if any) owns a given VFS path.
     * Matches paths starting with 'Vaults/{name}/'.
     * @param {string} path
     * @returns {Promise<Object|null>}  vault record or null
     */
    function getVaultForPath(path) {
        if (!path || typeof path !== 'string') return Promise.resolve(null);
        var normalized = path.replace(/\\/g, '/').replace(/\/+/g, '/');
        if (normalized.charAt(0) === '/') normalized = normalized.substring(1);

        if (normalized.indexOf(VAULT_DIR_PREFIX) !== 0) return Promise.resolve(null);

        return window.virtualFS.listVaults().then(function (vaults) {
            var realVaults = vaults.filter(function (v) { return isVisibleVaultRecord(v); });
            for (var i = 0; i < realVaults.length; i++) {
                var vaultDir = (realVaults[i].dirPath || '').replace(/\/+/g, '/').replace(/^\//, '');
                // Match exact dir or files under it
                if (normalized === vaultDir || normalized.indexOf(vaultDir + '/') === 0) {
                    return realVaults[i];
                }
            }
            return null;
        });
    }

    // --- Shared Vault Operations ---

    /**
     * Create an invite bundle for sharing a vault.
     * @param {string} vaultId
     * @param {string} passphrase - Shared passphrase for the invite
     * @param {'editor'|'viewer'} role
     * @returns {Promise<string>} - JSON invite bundle (base64-safe)
     */
    function createVaultInvite(vaultId, passphrase, role) {
        var vmk = getVMK(vaultId);
        if (!vmk) return Promise.reject(new Error('Vault must be unlocked'));
        if (!passphrase || passphrase.length < 4) return Promise.reject(new Error('Passphrase too short'));

        return window.virtualFS.getVault(vaultId).then(function (vault) {
            if (!vault) return Promise.reject(new Error('Vault not found'));

            // Generate salt for invite KEK
            var salt = crypto.getRandomValues(new Uint8Array(32));
            var params = { iterations: 100000, memCost: 65536, parallelism: 1 };

            return window.vaultCrypto.deriveKEK(passphrase, salt, params).then(function (inviteKEK) {
                // Wrap VMK with invite KEK
                return window.vaultCrypto.wrapKey(vmk, inviteKEK);
            }).then(function (wrapped) {
                var bundle = {
                    version: 1,
                    vaultId: vaultId,
                    vaultName: vault.name || 'Shared Vault',
                    role: role || 'editor',
                    salt: Array.from(salt),
                    encryptedVMK: Array.from(new Uint8Array(wrapped.wrapped)),
                    vmkIV: Array.from(new Uint8Array(wrapped.iv)),
                    kdfParams: params,
                    createdAt: Date.now(),
                    createdBy: window.virtualFS.getCurrentUser()
                };
                return btoa(JSON.stringify(bundle));
            });
        });
    }

    /**
     * Import a shared vault invite.
     * @param {string} bundleStr - Base64-encoded invite bundle
     * @param {string} passphrase - Shared passphrase
     * @param {string} ownPassword - User's own vault password
     * @returns {Promise<{vaultId, name}>}
     */
    function importVaultInvite(bundleStr, passphrase, ownPassword) {
        var bundle;
        try {
            bundle = JSON.parse(atob(bundleStr));
        } catch (e) {
            return Promise.reject(new Error('Invalid invite bundle'));
        }
        if (!bundle.version || !bundle.vaultId || !bundle.salt || !bundle.encryptedVMK) {
            return Promise.reject(new Error('Malformed invite bundle'));
        }

        var salt = new Uint8Array(bundle.salt);
        var encVMK = new Uint8Array(bundle.encryptedVMK).buffer;
        var vmkIV = new Uint8Array(bundle.vmkIV);
        var params = bundle.kdfParams || { iterations: 100000, memCost: 65536, parallelism: 1 };

        // Derive invite KEK from passphrase
        return window.vaultCrypto.deriveKEK(passphrase, salt, params).then(function (inviteKEK) {
            // Unwrap VMK
            return window.vaultCrypto.unwrapKey(encVMK, inviteKEK, vmkIV);
        }).then(function (vmk) {
            // Now wrap with our own KEK
            return getGlobalKDF().then(function (globalKDF) {
                return window.vaultCrypto.deriveKEK(ownPassword, globalKDF.salt, globalKDF.params);
            }).then(function (ownKEK) {
                return window.vaultCrypto.wrapKey(vmk, ownKEK).then(function (wrapped) {
                    // Check if we already have this vault locally
                    return window.virtualFS.getVault(bundle.vaultId).then(function (existing) {
                        if (existing) {
                            // Fix corrupted dirPath from earlier double-slash bug
                            var expectedDir = VAULT_DIR_PREFIX + (existing.name || bundle.vaultName || 'Shared');
                            if (existing.dirPath !== expectedDir) {
                                existing.dirPath = expectedDir;
                            }
                            // Update with shared access info
                            if (!existing.sharedWith) existing.sharedWith = [];
                            var username = window.virtualFS.getCurrentUser();
                            var alreadyShared = existing.sharedWith.some(function (s) { return s.username === username; });
                            if (!alreadyShared) {
                                existing.sharedWith.push({
                                    username: username,
                                    role: bundle.role || 'editor',
                                    addedAt: Date.now(),
                                    addedBy: bundle.createdBy || 'unknown'
                                });
                            }
                            // Always persist (may have fixed dirPath or added sharedWith)
                            return window.virtualFS.putVault(existing).then(function () {
                                // Ensure directories exist (may have been missed on earlier import)
                                return window.virtualFS.mkdir(VAULT_DIR_PREFIX.replace(/\/$/, ''), VFS_APP_ID).catch(function () {});
                            }).then(function () {
                                return window.virtualFS.mkdir(existing.dirPath, VFS_APP_ID).catch(function () {});
                            }).then(function () {
                                // Store VMK in memory so vault is immediately usable
                                _unlockedVMKs[existing.id] = vmk;
                                return existing;
                            });
                        }

                        // Create new vault record for this shared vault
                        var vaultRecord = {
                            id: bundle.vaultId,
                            name: bundle.vaultName || 'Shared Vault',
                            dirPath: VAULT_DIR_PREFIX + (bundle.vaultName || 'Shared'),
                            wrappedVMK: wrapped.wrapped,
                            vmkIV: wrapped.iv,
                            created: Date.now(),
                            defaultPolicy: { encryption: 'e2ee', compression: 'auto' },
                            ownerUsername: bundle.createdBy || 'unknown',
                            sharedWith: [{
                                username: window.virtualFS.getCurrentUser(),
                                role: bundle.role || 'editor',
                                wrappedVMK: wrapped.wrapped,
                                vmkIV: wrapped.iv,
                                addedAt: Date.now(),
                                addedBy: bundle.createdBy || 'unknown'
                            }]
                        };
                        return window.virtualFS.putVault(vaultRecord).then(function () {
                            // Create parent Vaults/ dir then vault dir
                            return window.virtualFS.mkdir(VAULT_DIR_PREFIX.replace(/\/$/, ''), VFS_APP_ID).catch(function () {});
                        }).then(function () {
                            return window.virtualFS.mkdir(vaultRecord.dirPath, VFS_APP_ID).catch(function () {});
                        }).then(function () {
                            // Store VMK in memory
                            _unlockedVMKs[bundle.vaultId] = vmk;
                            return vaultRecord;
                        });
                    });
                });
            });
        });
    }

    /**
     * Get the role of the current user for a vault.
     * @param {object} vault
     * @returns {'owner'|'editor'|'viewer'|null}
     */
    function getVaultRole(vault) {
        if (!vault) return null;
        var user = window.virtualFS.getCurrentUser();
        if (vault.ownerUsername === user || !vault.ownerUsername) return 'owner';
        if (vault.sharedWith) {
            for (var i = 0; i < vault.sharedWith.length; i++) {
                if (vault.sharedWith[i].username === user) {
                    return vault.sharedWith[i].role;
                }
            }
        }
        // If VMK is available (e.g., created locally), treat as owner
        if (_unlockedVMKs[vault.id]) return 'owner';
        return null;
    }

    function attemptAutoUnlockFromLoginSecret(reason) {
        if (_autoUnlockPromise) return _autoUnlockPromise;
        _autoUnlockPromise = isAnyVaultConfigured().then(function (configured) {
            if (!configured || isUnlocked()) return false;
            if (!window.loginManager || typeof window.loginManager.getStorageSecretInfo !== 'function') return false;
            return Promise.resolve(window.loginManager.getStorageSecretInfo({
                promptIfMissing: false,
                title: 'Unlock Vaults'
            })).then(function (secretInfo) {
                if (!(secretInfo && secretInfo.secret)) return false;
                return unlockVaults(secretInfo.secret).then(function (ok) {
                    return !!ok;
                }).catch(function () {
                    return false;
                });
            });
        }).finally(function () {
            _autoUnlockPromise = null;
        });
        return _autoUnlockPromise;
    }

    /**
     * Revoke access for a user from a vault.
     */
    function revokeAccess(vaultId, username) {
        return window.virtualFS.getVault(vaultId).then(function (vault) {
            if (!vault) return Promise.reject(new Error('Vault not found'));
            if (!vault.sharedWith) return vault;
            vault.sharedWith = vault.sharedWith.filter(function (s) { return s.username !== username; });
            return window.virtualFS.putVault(vault);
        });
    }

    window.vaultManager = {
        createVault: createVault,
        unlockVaults: unlockVaults,
        lockVaults: lockVaults,
        isUnlocked: isUnlocked,
        isAnyVaultConfigured: isAnyVaultConfigured,
        changePassword: changePassword,
        unlockWithRecovery: unlockWithRecovery,
        listVaults: listVaultsInfo,
        deleteVault: deleteVault,
        getVMK: getVMK,
        getVaultForPath: getVaultForPath,
        // v5: shared vault operations
        createVaultInvite: createVaultInvite,
        importVaultInvite: importVaultInvite,
        getVaultRole: getVaultRole,
        revokeAccess: revokeAccess,
        attemptAutoUnlockFromLoginSecret: attemptAutoUnlockFromLoginSecret
    };

    window.addEventListener('loginStateChanged', function (event) {
        var detail = event && event.detail ? event.detail : {};
        if (detail && detail.loggedIn && !detail.offline) {
            attemptAutoUnlockFromLoginSecret('loginStateChanged').catch(function () { return false; });
        } else {
            lockVaults();
        }
    });

    setTimeout(function () {
        try {
            if (window.loginManager &&
                typeof window.loginManager.isLoggedIn === 'function' &&
                window.loginManager.isLoggedIn()) {
                attemptAutoUnlockFromLoginSecret('startup').catch(function () { return false; });
            }
        } catch (e) {
            // ignore
        }
    }, 0);
})();
