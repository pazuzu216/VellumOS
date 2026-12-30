const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');

const PATCH_MARKER = '__vellumRoomManifestOverwriteShimPatched';

const pathToString = (targetPath) => {
  if (targetPath instanceof URL) return targetPath.pathname;
  return typeof targetPath === 'string' ? targetPath : String(targetPath || '');
};

const isRoomManifestPath = (targetPath) =>
  /(?:^|[\\/])[^\\/]+-room-manifest\.json$/i.test(pathToString(targetPath));

const isPermissionDeleteError = (err) => {
  const code = String((err && err.code) || '');
  const syscall = String((err && err.syscall) || '');
  const message = String((err && err.message) || err || '');
  return code === 'EPERM' || (/\bEPERM\b/i.test(message) && /(?:unlink|rm|delete|operation not permitted)/i.test(`${syscall} ${message}`));
};

const shouldHandleDeleteError = (err, targetPath) =>
  isRoomManifestPath(targetPath) && isPermissionDeleteError(err);

const shouldHandleWriteError = (err, targetPath) => {
  if (!isRoomManifestPath(targetPath)) return false;
  const code = String((err && err.code) || '');
  const syscall = String((err && err.syscall) || '');
  const message = String((err && err.message) || err || '');
  return code === 'EPERM' || (/\bEPERM\b/i.test(message) && /(?:open|write|truncate|operation not permitted)/i.test(`${syscall} ${message}`));
};

const logHandled = (api, targetPath, err) => {
  console.warn('[vellum] ignored EPERM deleting room manifest during overwrite', {
    api,
    path: pathToString(targetPath),
    message: String((err && err.message) || err || '')
  });
};

const logWriteRetry = (api, targetPath, err) => {
  console.warn('[vellum] retrying EPERM room manifest write after chmod', {
    api,
    path: pathToString(targetPath),
    message: String((err && err.message) || err || '')
  });
};

const chmodWritableSync = (targetPath) => {
  try {
    fs.chmodSync(targetPath, 0o666);
  } catch {}
};

const chmodWritable = async (targetPath) => {
  try {
    await fsPromises.chmod(targetPath, 0o666);
  } catch {}
};

const patchFs = () => {
  if (fs[PATCH_MARKER]) return;
  fs[PATCH_MARKER] = true;

  const originalUnlink = fs.unlink.bind(fs);
  fs.unlink = (path, callback) => {
    originalUnlink(path, (err) => {
      if (!shouldHandleDeleteError(err, path)) {
        callback(err);
        return;
      }

      logHandled('fs.unlink', path, err);
      chmodWritable(path).then(() => {
        originalUnlink(path, (retryErr) => {
          callback(shouldHandleDeleteError(retryErr, path) ? null : retryErr);
        });
      });
    });
  };

  const originalUnlinkSync = fs.unlinkSync.bind(fs);
  fs.unlinkSync = (path) => {
    try {
      return originalUnlinkSync(path);
    } catch (err) {
      if (!shouldHandleDeleteError(err, path)) throw err;
      logHandled('fs.unlinkSync', path, err);
      chmodWritableSync(path);
      try {
        return originalUnlinkSync(path);
      } catch (retryErr) {
        if (!shouldHandleDeleteError(retryErr, path)) throw retryErr;
      }
    }
  };

  const originalRm = fs.rm.bind(fs);
  fs.rm = (path, ...args) => {
    const callback = args.pop();
    originalRm(path, ...args, (err) => {
      if (!shouldHandleDeleteError(err, path)) {
        callback(err);
        return;
      }

      logHandled('fs.rm', path, err);
      chmodWritable(path).then(() => {
        originalRm(path, ...args, (retryErr) => {
          callback(shouldHandleDeleteError(retryErr, path) ? null : retryErr);
        });
      });
    });
  };

  const originalRmSync = fs.rmSync.bind(fs);
  fs.rmSync = (path, options) => {
    try {
      return originalRmSync(path, options);
    } catch (err) {
      if (!shouldHandleDeleteError(err, path)) throw err;
      logHandled('fs.rmSync', path, err);
      chmodWritableSync(path);
      try {
        return originalRmSync(path, options);
      } catch (retryErr) {
        if (!shouldHandleDeleteError(retryErr, path)) throw retryErr;
      }
    }
  };

  const originalWriteFile = fs.writeFile.bind(fs);
  fs.writeFile = (path, data, ...args) => {
    const callback = args.pop();
    originalWriteFile(path, data, ...args, (err) => {
      if (!shouldHandleWriteError(err, path)) {
        callback(err);
        return;
      }

      logWriteRetry('fs.writeFile', path, err);
      chmodWritable(path).then(() => {
        originalWriteFile(path, data, ...args, callback);
      });
    });
  };

  const originalWriteFileSync = fs.writeFileSync.bind(fs);
  fs.writeFileSync = (path, data, options) => {
    try {
      return originalWriteFileSync(path, data, options);
    } catch (err) {
      if (!shouldHandleWriteError(err, path)) throw err;
      logWriteRetry('fs.writeFileSync', path, err);
      chmodWritableSync(path);
      return originalWriteFileSync(path, data, options);
    }
  };

  const originalOpen = fs.open.bind(fs);
  fs.open = (path, flags, ...args) => {
    const callback = args.pop();
    originalOpen(path, flags, ...args, (err, fd) => {
      if (!shouldHandleWriteError(err, path)) {
        callback(err, fd);
        return;
      }

      logWriteRetry('fs.open', path, err);
      chmodWritable(path).then(() => {
        originalOpen(path, flags, ...args, callback);
      });
    });
  };

  const originalOpenSync = fs.openSync.bind(fs);
  fs.openSync = (path, flags, mode) => {
    try {
      return originalOpenSync(path, flags, mode);
    } catch (err) {
      if (!shouldHandleWriteError(err, path)) throw err;
      logWriteRetry('fs.openSync', path, err);
      chmodWritableSync(path);
      return originalOpenSync(path, flags, mode);
    }
  };

  const originalCreateWriteStream = fs.createWriteStream.bind(fs);
  fs.createWriteStream = (path, options) => {
    if (isRoomManifestPath(path)) chmodWritableSync(path);
    return originalCreateWriteStream(path, options);
  };

  if (fs.promises) {
    const originalPromisesUnlink = fs.promises.unlink.bind(fs.promises);
    fs.promises.unlink = async (path) => {
      try {
        return await originalPromisesUnlink(path);
      } catch (err) {
        if (!shouldHandleDeleteError(err, path)) throw err;
        logHandled('fs.promises.unlink', path, err);
        await chmodWritable(path);
        try {
          return await originalPromisesUnlink(path);
        } catch (retryErr) {
          if (!shouldHandleDeleteError(retryErr, path)) throw retryErr;
        }
      }
    };

    const originalPromisesRm = fs.promises.rm.bind(fs.promises);
    fs.promises.rm = async (path, options) => {
      try {
        return await originalPromisesRm(path, options);
      } catch (err) {
        if (!shouldHandleDeleteError(err, path)) throw err;
        logHandled('fs.promises.rm', path, err);
        await chmodWritable(path);
        try {
          return await originalPromisesRm(path, options);
        } catch (retryErr) {
          if (!shouldHandleDeleteError(retryErr, path)) throw retryErr;
        }
      }
    };

    const originalPromisesWriteFile = fs.promises.writeFile.bind(fs.promises);
    fs.promises.writeFile = async (path, data, options) => {
      try {
        return await originalPromisesWriteFile(path, data, options);
      } catch (err) {
        if (!shouldHandleWriteError(err, path)) throw err;
        logWriteRetry('fs.promises.writeFile', path, err);
        await chmodWritable(path);
        return await originalPromisesWriteFile(path, data, options);
      }
    };

    const originalPromisesOpen = fs.promises.open.bind(fs.promises);
    fs.promises.open = async (path, flags, mode) => {
      try {
        return await originalPromisesOpen(path, flags, mode);
      } catch (err) {
        if (!shouldHandleWriteError(err, path)) throw err;
        logWriteRetry('fs.promises.open', path, err);
        await chmodWritable(path);
        return await originalPromisesOpen(path, flags, mode);
      }
    };
  }
};

const patchFsPromises = () => {
  if (fsPromises[PATCH_MARKER]) return;
  fsPromises[PATCH_MARKER] = true;

  const originalUnlink = fsPromises.unlink.bind(fsPromises);
  fsPromises.unlink = async (path) => {
    try {
      return await originalUnlink(path);
    } catch (err) {
      if (!shouldHandleDeleteError(err, path)) throw err;
      logHandled('fs/promises.unlink', path, err);
      await chmodWritable(path);
      try {
        return await originalUnlink(path);
      } catch (retryErr) {
        if (!shouldHandleDeleteError(retryErr, path)) throw retryErr;
      }
    }
  };

  const originalRm = fsPromises.rm.bind(fsPromises);
  fsPromises.rm = async (path, options) => {
    try {
      return await originalRm(path, options);
    } catch (err) {
      if (!shouldHandleDeleteError(err, path)) throw err;
      logHandled('fs/promises.rm', path, err);
      await chmodWritable(path);
      try {
        return await originalRm(path, options);
      } catch (retryErr) {
        if (!shouldHandleDeleteError(retryErr, path)) throw retryErr;
      }
    }
  };

  const originalWriteFile = fsPromises.writeFile.bind(fsPromises);
  fsPromises.writeFile = async (path, data, options) => {
    try {
      return await originalWriteFile(path, data, options);
    } catch (err) {
      if (!shouldHandleWriteError(err, path)) throw err;
      logWriteRetry('fs/promises.writeFile', path, err);
      await chmodWritable(path);
      return await originalWriteFile(path, data, options);
    }
  };

  const originalOpen = fsPromises.open.bind(fsPromises);
  fsPromises.open = async (path, flags, mode) => {
    try {
      return await originalOpen(path, flags, mode);
    } catch (err) {
      if (!shouldHandleWriteError(err, path)) throw err;
      logWriteRetry('fs/promises.open', path, err);
      await chmodWritable(path);
      return await originalOpen(path, flags, mode);
    }
  };
};

patchFs();
patchFsPromises();
syncBuiltinESMExports();

globalThis.__vellumRoomManifestOverwriteShim = {
  build: '1.1.0',
  loadedAt: new Date().toISOString()
};

console.info('[vellum] room manifest overwrite shim loaded');

module.exports = { shouldHandleDeleteError };
