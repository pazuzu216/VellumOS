(function (root) {
  'use strict';

  var APP_TITLE = 'Vellum DOS Machine v0.11.1';
  var DOS_READY_MARKER = '__VELLUM_READY__.TAG';
  var state = null;
  var runtime = null;
  var shaderDisplay = null;
  var ui = {};
  var busy = false;
  var lastBootSignature = '';
  var PROFILE_FORMAT = 'vellum-dos-machine-profile-v1';
  var RECENT_PROFILE_FORMAT = 'vellum-dos-machine-recent-profile-v1';
  var MANAGED_PROGRAM_ROOT = 'home:/Applications Data/DOS/Programs';
  var importDraft = null;
  var zipImportDraft = null;
  var recentEditDraft = null;
  var pendingKeyboardPadBind = '';
  var KEYBOARD_PAD_CONTROLS = [
    { id: 'up', label: 'Up', target: 'DOS Up', defaultCode: 'KeyW' },
    { id: 'down', label: 'Down', target: 'DOS Down', defaultCode: 'KeyS' },
    { id: 'left', label: 'Left', target: 'DOS Left', defaultCode: 'KeyA' },
    { id: 'right', label: 'Right', target: 'DOS Right', defaultCode: 'KeyD' },
    { id: 'a', label: 'Button A', target: 'DOS Enter', defaultCode: 'KeyJ' },
    { id: 'b', label: 'Button B', target: 'DOS Esc', defaultCode: 'KeyK' },
    { id: 'x', label: 'Button X', target: 'DOS Space', defaultCode: 'KeyU' },
    { id: 'y', label: 'Button Y', target: 'DOS Ctrl', defaultCode: 'KeyI' },
    { id: 'l', label: 'Shoulder L', target: 'DOS Alt', defaultCode: 'KeyQ' },
    { id: 'r', label: 'Shoulder R', target: 'DOS Shift', defaultCode: 'KeyE' }
  ];

  function cloneDefaultKeyboardPadMap() {
    var map = {};
    KEYBOARD_PAD_CONTROLS.forEach(function (control) {
      map[control.id] = control.defaultCode;
    });
    return map;
  }

  function formatTimestamp(value) {
    if (!value) return 'Never';
    return new Date(value).toLocaleString();
  }

  function formatBytes(value) {
    var bytes = Number(value || 0);
    if (!isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function appendLog(level, message) {
    var line = document.createElement('div');
    line.className = 'log-line' + (level ? ' ' + level : '');
    line.innerHTML = '<strong>[' + new Date().toLocaleTimeString() + ']</strong> ' + escapeHtml(message);
    ui.logOutput.prepend(line);
  }

  function basename(path) {
    var parts = String(path || '').replace(/\/+$/, '').split('/');
    return parts[parts.length - 1] || '';
  }

  function normalizeStorageSelection(path, fallback) {
    var value = String(path || '').trim();
    if (!value) return String(fallback || '');
    if (value.indexOf('home:/') === 0) return value;
    if (value.indexOf('home/') === 0) {
      var parts = value.split('/');
      if (parts.length >= 3) {
        return 'home:/' + parts.slice(2).join('/');
      }
    }
    if (value.indexOf('server:/') === 0) return 'server:/' + value.slice(8).replace(/^\/+/, '');
    if (value.indexOf('server/') === 0) {
      return 'server:/' + value.slice(7).replace(/^\/+/, '');
    }
    return value;
  }

  function cloneStorageRef(ref) {
    if (!ref || typeof ref !== 'object') return null;
    return {
      source: String(ref.source || '').trim().toLowerCase() === 'server' ? 'server' : 'home',
      canonicalPath: String(ref.canonicalPath || '').trim(),
      backendPath: String(ref.backendPath || '').trim(),
      displayPath: String(ref.displayPath || ref.canonicalPath || ref.backendPath || '').trim()
    };
  }

  function buildStorageRefFromSelection(selection) {
    var value = normalizeStorageSelection(selection, '');
    if (!value) return null;
    if (value.indexOf('server:/') === 0) {
      return {
        source: 'server',
        canonicalPath: '',
        backendPath: value.slice(8).replace(/^\/+/, ''),
        displayPath: value
      };
    }
    return {
      source: 'home',
      canonicalPath: value,
      backendPath: '',
      displayPath: value
    };
  }

  function selectionFromStorageRef(ref, fallback) {
    var normalized = cloneStorageRef(ref);
    if (!normalized) return String(fallback || '');
    if (normalized.source === 'server') {
      return normalized.backendPath ? ('server:/' + normalized.backendPath.replace(/^\/+/, '')) : String(fallback || '');
    }
    return normalizeStorageSelection(normalized.canonicalPath || normalized.displayPath, fallback);
  }

  function normalizeStorageRef(ref, fallbackSelection) {
    var normalized = cloneStorageRef(ref);
    if (normalized) {
      if (normalized.source === 'server') {
        normalized.backendPath = String(normalized.backendPath || '').trim().replace(/^\/+/, '');
        normalized.displayPath = normalized.displayPath || ('server:/' + normalized.backendPath);
        return normalized.backendPath ? normalized : buildStorageRefFromSelection(fallbackSelection);
      }
      normalized.canonicalPath = normalizeStorageSelection(normalized.canonicalPath || normalized.displayPath, fallbackSelection || '');
      normalized.displayPath = normalized.displayPath || normalized.canonicalPath;
      return normalized.canonicalPath ? normalized : buildStorageRefFromSelection(fallbackSelection);
    }
    return buildStorageRefFromSelection(fallbackSelection);
  }

  function describeStorageSelection(selection, ref) {
    var normalizedRef = normalizeStorageRef(ref, selection);
    if (normalizedRef) return normalizedRef.displayPath || selectionFromStorageRef(normalizedRef, selection);
    return normalizeStorageSelection(selection, '');
  }

  function createStorageSelectionFromPicker(result) {
    if (!result || !result.selected) return null;
    var source = String(result.source || result.backend || '').trim().toLowerCase();
    if (source === 'vfs') source = 'home';
    if (source !== 'home' && source !== 'server') return null;
    var ref = {
      source: source,
      canonicalPath: source === 'home' ? String(result.canonicalPath || result.path || '').trim() : '',
      backendPath: source === 'server' ? String(result.backendPath || result.path || '').trim() : String(result.backendPath || '').trim(),
      displayPath: String(result.displayPath || result.canonicalPath || result.backendPath || result.path || '').trim()
    };
    var selection = selectionFromStorageRef(ref, '');
    if (!selection) return null;
    ref = normalizeStorageRef(ref, selection);
    return { selection: selection, ref: ref };
  }

  function setSharedStorageSelection(selection, ref) {
    state.sharedDir = normalizeStorageSelection(selection, root.DosMachineConfigStore.defaults.sharedDir);
    state.sharedDirRef = normalizeStorageRef(ref, state.sharedDir);
  }

  function setProgramStorageSelection(selection, ref) {
    state.programDir = normalizeStorageSelection(selection, '');
    state.programDirRef = normalizeStorageRef(ref, state.programDir);
  }

  function normalizeLaunchCommand(text) {
    return String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\s+$/, '');
  }

  function normalizeViewportMode(value) {
    var text = String(value || '').trim().toLowerCase();
    if (text === 'fit' || text === 'fill') return text;
    return 'native';
  }

  function normalizeCrtMode(value) {
    return String(value || '').trim().toLowerCase() === 'aliens-shader' ? 'aliens-shader' : 'overlay';
  }

  function normalizeMouseMode(value) {
    return String(value || '').trim().toLowerCase() === 'touchscreen' ? 'touchscreen' : 'desktop';
  }

  function normalizeGamepadMode(value) {
    var text = String(value || '').trim().toLowerCase();
    if (text === 'keys' || text === 'mouse') return text;
    return 'off';
  }

  function normalizeKeyboardPadBinding(value) {
    var text = String(value || '').trim();
    if (!text) return '';
    return text.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
  }

  function normalizeKeyboardPadMap(source) {
    var defaults = cloneDefaultKeyboardPadMap();
    var input = source && typeof source === 'object' ? source : {};
    var map = {};
    KEYBOARD_PAD_CONTROLS.forEach(function (control) {
      var hasOwn = Object.prototype.hasOwnProperty.call(input, control.id);
      map[control.id] = normalizeKeyboardPadBinding(hasOwn ? input[control.id] : defaults[control.id]);
    });
    return map;
  }

  function isKeyboardPadEnabled(value) {
    return value === true;
  }

  function getKeyboardPadControlMeta(controlId) {
    var i;
    for (i = 0; i < KEYBOARD_PAD_CONTROLS.length; i += 1) {
      if (KEYBOARD_PAD_CONTROLS[i].id === controlId) return KEYBOARD_PAD_CONTROLS[i];
    }
    return null;
  }

  function formatKeyboardPadBinding(code) {
    var value = String(code || '').trim();
    var punctuation = {
      Backquote: '`',
      Minus: '-',
      Equal: '=',
      BracketLeft: '[',
      BracketRight: ']',
      Backslash: '\\',
      Semicolon: ';',
      Quote: '\'',
      Comma: ',',
      Period: '.',
      Slash: '/'
    };
    if (!value) return 'Unbound';
    if (/^Key[A-Z]$/i.test(value)) return value.slice(3).toUpperCase();
    if (/^Digit[0-9]$/i.test(value)) return value.slice(5);
    if (/^Numpad[0-9]$/i.test(value)) return 'Num ' + value.slice(6);
    if (/^F[0-9]{1,2}$/i.test(value)) return value.toUpperCase();
    if (value === 'ArrowUp') return 'Up';
    if (value === 'ArrowDown') return 'Down';
    if (value === 'ArrowLeft') return 'Left';
    if (value === 'ArrowRight') return 'Right';
    if (value === 'Escape') return 'Esc';
    if (value === 'Enter') return 'Enter';
    if (value === 'Space') return 'Space';
    if (value === 'Backspace') return 'Backspace';
    if (value === 'Delete') return 'Delete';
    if (value === 'Tab') return 'Tab';
    if (value === 'CapsLock') return 'Caps Lock';
    if (value === 'ShiftLeft') return 'Left Shift';
    if (value === 'ShiftRight') return 'Right Shift';
    if (value === 'ControlLeft') return 'Left Ctrl';
    if (value === 'ControlRight') return 'Right Ctrl';
    if (value === 'AltLeft') return 'Left Alt';
    if (value === 'AltRight') return 'Right Alt';
    if (value === 'MetaLeft') return 'Left Meta';
    if (value === 'MetaRight') return 'Right Meta';
    if (value === 'PageUp') return 'Page Up';
    if (value === 'PageDown') return 'Page Down';
    if (value === 'NumLock') return 'Num Lock';
    if (value === 'ScrollLock') return 'Scroll Lock';
    if (punctuation[value]) return punctuation[value];
    return value.replace(/([a-z])([A-Z])/g, '$1 $2');
  }

  function getKeyboardPadCaptureMessage() {
    var control = getKeyboardPadControlMeta(pendingKeyboardPadBind);
    if (!control) return 'Click a binding to change it.';
    return 'Press a key for ' + control.label + '. Esc cancels. Backspace or Delete clears.';
  }

  function assignKeyboardPadBinding(controlId, code) {
    var binding = normalizeKeyboardPadBinding(code);
    var nextMap = normalizeKeyboardPadMap(state.keyboardPadMap);
    KEYBOARD_PAD_CONTROLS.forEach(function (control) {
      if (binding && nextMap[control.id] === binding) {
        nextMap[control.id] = '';
      }
    });
    nextMap[controlId] = binding;
    state.keyboardPadMap = nextMap;
  }

  function safeSlug(text) {
    return String(text || 'import')
      .toLowerCase()
      .replace(/\.[a-z0-9]+$/i, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'import';
  }

  function normalizeDisplayLabel(value, fallback) {
    var text = String(value || '').replace(/\s+/g, ' ').trim();
    if (!text) text = String(fallback || '').replace(/\s+/g, ' ').trim();
    return text.slice(0, 72) || 'Imported Program';
  }

  function normalizeDisplayIcon(value, fallback) {
    var icon = String(value || fallback || 'APP').trim().toUpperCase();
    var allowed = {
      APP: true,
      GAME: true,
      UTIL: true,
      DOS: true,
      ZIP: true,
      FD: true,
      CD: true,
      IMG: true
    };
    return allowed[icon] ? icon : String(fallback || 'APP').trim().toUpperCase();
  }

  function normalizeProfileNotes(value) {
    return String(value || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .trim()
      .slice(0, 1200);
  }

  function normalizeProfileTags(value) {
    var source = Array.isArray(value) ? value.join(',') : String(value || '');
    var seen = Object.create(null);
    return source.split(/[,;\n]/).map(function (tag) {
      return String(tag || '').replace(/\s+/g, ' ').trim();
    }).filter(function (tag) {
      var key = tag.toLowerCase();
      if (!tag || seen[key]) return false;
      seen[key] = true;
      return true;
    }).slice(0, 12);
  }

  function formatProfileTags(tags) {
    return normalizeProfileTags(tags).join(', ');
  }

  function normalizeIpxBackendHost(value) {
    var text = String(value || '').trim();
    if (!text) return 'wss://netherlands.dos.zone';
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
      text = 'wss://' + text;
    }
    text = text.replace(/\/+$/, '');
    return text || 'wss://netherlands.dos.zone';
  }

  function normalizeIpxRoom(value) {
    var text = String(value || '').trim().replace(/\s+/g, '-');
    return text || 'vellum';
  }

  function deriveIpxBackendName(hostValue) {
    var host = normalizeIpxBackendHost(hostValue);
    try {
      var url = new URL(host);
      return String((url.hostname || 'ipx') + (url.port ? ('-' + url.port) : ''))
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'ipx';
    } catch (err) {
      return String(host || 'ipx')
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'ipx';
    }
  }

  function inferImportLabel(sourceLabel, launchCommand, targetDir) {
    var launchBase = '';
    var sourceBase = basename(sourceLabel || '');
    if (launchCommand) {
      launchBase = String(launchCommand).split(/\r?\n/)[0].trim().split(/\s+/)[0] || '';
      launchBase = basename(launchBase.replace(/\\/g, '/'));
    }
    return normalizeDisplayLabel(
      sourceBase.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' '),
      launchBase.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ') || basename(targetDir || '')
    );
  }

  function inferImportIcon(kind, imageMeta) {
    if (kind === 'image') {
      if (imageMeta && imageMeta.bootable) return 'FD';
      if (imageMeta && imageMeta.mountType === 'cdrom') return 'CD';
      return 'IMG';
    }
    return 'APP';
  }

  function createProfileId(seed) {
    return safeSlug(seed || 'profile') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function normalizeRecentPrograms(list) {
    return (Array.isArray(list) ? list : []).map(function (entry) {
      if (!entry || typeof entry !== 'object') return null;
      return {
        profileId: String(entry.profileId || ('legacy-' + safeSlug((entry.targetDir || '') + '-' + (entry.addedAt || Date.now())))),
        targetDir: String(entry.targetDir || ''),
        sourceLabel: String(entry.sourceLabel || basename(entry.targetDir) || 'Imported Program'),
        displayLabel: normalizeDisplayLabel(entry.displayLabel, entry.sourceLabel || basename(entry.targetDir) || 'Imported Program'),
        displayIcon: normalizeDisplayIcon(entry.displayIcon, inferImportIcon(entry.kind, entry.imageMeta)),
        notes: normalizeProfileNotes(entry.notes),
        tags: normalizeProfileTags(entry.tags),
        kind: String(entry.kind || 'zip'),
        launchCommand: normalizeLaunchCommand(entry.launchCommand || ''),
        presetId: root.DosMachinePresets.get(entry.presetId || 'dos-app').id,
        imageFilename: entry.imageFilename ? String(entry.imageFilename) : '',
        imageMeta: entry.imageMeta && typeof entry.imageMeta === 'object' ? {
          label: String(entry.imageMeta.label || ''),
          mountType: String(entry.imageMeta.mountType || ''),
          defaultTarget: String(entry.imageMeta.defaultTarget || ''),
          bootable: !!entry.imageMeta.bootable
        } : null,
        mountTarget: entry.mountTarget ? String(entry.mountTarget) : '',
        bootMode: entry.bootMode ? String(entry.bootMode) : '',
        addedAt: Number(entry.addedAt || Date.now()),
        lastUsedAt: Number(entry.lastUsedAt || entry.addedAt || Date.now())
      };
    }).filter(function (entry) {
      return entry && entry.profileId && entry.targetDir;
    }).sort(function (a, b) {
      return (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
    }).slice(0, 8);
  }

  function sanitizeImportRelativePath(path) {
    var parts = String(path || '').replace(/\\/g, '/').split('/');
    var clean = [];
    for (var i = 0; i < parts.length; i += 1) {
      var part = String(parts[i] || '').trim();
      if (!part || part === '.') continue;
      if (part === '..') return '';
      clean.push(part.replace(/[:*?"<>|]/g, '_'));
    }
    return clean.join('/');
  }

  function buildManagedImportDir(kind, filename) {
    return root.DosMachineHost.util.normalizePath(
      MANAGED_PROGRAM_ROOT + '/' + kind + '-' + safeSlug(filename) + '-' + Date.now()
    );
  }

  function collectParentDirs(relativePath) {
    var parts = String(relativePath || '').split('/');
    var dirs = [];
    for (var i = 1; i < parts.length; i += 1) {
      dirs.push(parts.slice(0, i).join('/'));
    }
    return dirs;
  }

  function ensureManagedProgramRoot() {
    var chain = Promise.resolve();
    [
      'home:/Applications Data',
      'home:/Applications Data/DOS',
      MANAGED_PROGRAM_ROOT
    ].forEach(function (path) {
      chain = chain.then(function () {
        return root.DosMachineHost.vfs.mkdir(path).catch(function () {});
      });
    });
    return chain;
  }

  function writeManagedImport(targetDir, files) {
    var dirs = {};
    var normalizedFiles = [];
    var totalBytes = 0;
    var chain = Promise.resolve();

    files.forEach(function (entry) {
      var relativePath = sanitizeImportRelativePath(entry && entry.relativePath);
      var bytes = entry && entry.bytes instanceof Uint8Array ? entry.bytes : new Uint8Array((entry && entry.bytes) || 0);
      if (!relativePath || !bytes.length) return;
      normalizedFiles.push({
        relativePath: relativePath,
        bytes: bytes
      });
      totalBytes += bytes.length;
      collectParentDirs(relativePath).forEach(function (dir) {
        if (dir) dirs[dir] = true;
      });
    });

    if (!normalizedFiles.length) {
      return Promise.reject(new Error('No importable files were found.'));
    }

    return ensureManagedProgramRoot().then(function () {
      return root.DosMachineHost.vfs.mkdir(targetDir).catch(function () {});
    }).then(function () {
      Object.keys(dirs).sort(function (a, b) { return a.length - b.length; }).forEach(function (dir) {
        chain = chain.then(function () {
          return root.DosMachineHost.vfs.mkdir(targetDir + '/' + dir).catch(function () {});
        });
      });
      normalizedFiles.forEach(function (fileEntry) {
        chain = chain.then(function () {
          return root.DosMachineHost.vfs.writeBytes(targetDir + '/' + fileEntry.relativePath, fileEntry.bytes);
        });
      });
      return chain.then(function () {
        return {
          fileCount: normalizedFiles.length,
          totalBytes: totalBytes
        };
      });
    });
  }

  function buildImageImportGuide(filename) {
    var name = String(filename || 'DISK.IMG').replace(/\\/g, '/').split('/').pop();
    var upper = name.toUpperCase();
    var imageMeta = classifyImageImport(name);
    var mountHint = 'IMGMOUNT ' + imageMeta.defaultTarget + ' ' + upper + ' -t ' + imageMeta.mountType;
    return new TextEncoder().encode(
      [
        'Vellum DOS Machine imported disk/image',
        '',
        'File: ' + upper,
        'Kind: ' + imageMeta.label,
        '',
        'Try one of these commands from C:\\APP:',
        '  ' + mountHint,
        '  ' + imageMeta.defaultTarget + ':',
        '  DIR',
        imageMeta.bootable ? ('  BOOT ' + upper) : '',
        '',
        'This import stores the raw image file in C:\\APP for manual DOS use.'
      ].join('\r\n') + '\r\n'
    );
  }

  function classifyImageImport(filename) {
    var name = String(filename || '').replace(/^.*[\\/]/, '');
    var ext = name.indexOf('.') !== -1 ? name.split('.').pop().toLowerCase() : '';
    if (/^(iso|cue|bin)$/.test(ext)) {
      return {
        label: 'CD / ISO image',
        mountType: 'iso',
        defaultTarget: 'D',
        bootable: false
      };
    }
    if (/^(img|ima|flp|vfd)$/.test(ext)) {
      return {
        label: 'Floppy image',
        mountType: 'floppy',
        defaultTarget: 'A',
        bootable: true
      };
    }
    return {
      label: 'Disk image',
      mountType: 'floppy',
      defaultTarget: 'A',
      bootable: false
    };
  }

  function buildImageLaunchCommand(filename, options) {
    var upper = String(filename || 'DISK.IMG').replace(/^.*[\\/]/, '').toUpperCase();
    var imageMeta = (options && options.imageMeta) || classifyImageImport(upper);
    var target = String((options && options.mountTarget) || imageMeta.defaultTarget || 'A').toUpperCase() === 'D' ? 'D' : 'A';
    var bootMode = String((options && options.bootMode) || 'browse');
    var lines = [];
    if (bootMode === 'boot-image' && imageMeta.bootable) {
      return 'BOOT ' + upper;
    }
    lines.push('IMGMOUNT ' + target + ' ' + upper + ' -t ' + imageMeta.mountType);
    if (bootMode !== 'mount-only') {
      lines.push(target + ':');
    }
    if (bootMode === 'browse') {
      lines.push('DIR');
    }
    return lines.join('\n');
  }

  function guessProgramHintName(text) {
    var clean = String(text || '').replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/i, '');
    return clean.toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  function scoreLaunchCandidate(path, hintName) {
    var cleanPath = String(path || '').replace(/\\/g, '/');
    var parts = cleanPath.split('/');
    var name = parts[parts.length - 1] || '';
    var stem = name.replace(/\.[a-z0-9]+$/i, '');
    var ext = (name.match(/\.([a-z0-9]+)$/i) || [,''])[1].toLowerCase();
    var compactStem = guessProgramHintName(stem);
    var depth = Math.max(0, parts.length - 1);
    var score = 0;

    if (ext === 'exe') score += 70;
    else if (ext === 'com') score += 62;
    else if (ext === 'bat') score += 55;

    score += Math.max(0, 24 - (depth * 5));

    if (hintName) {
      if (compactStem === hintName) score += 80;
      else if (compactStem.indexOf(hintName) !== -1 || hintName.indexOf(compactStem) !== -1) score += 35;
    }

    if (/^(play|run|start|game|main|go)$/i.test(stem)) score += 12;
    if (/demo/i.test(stem)) score -= 15;
    if (/(setup|install|config|uninst|uninstall|remove|readme|manual|docs?|help|register|order|test|editor)/i.test(stem)) score -= 90;
    if (/^(command|dos4gw|pkunzip|pkzip|extract|unzip)$/i.test(stem)) score -= 110;

    return score;
  }

  function pickLaunchCandidate(paths, sourceName) {
    var hintName = guessProgramHintName(sourceName);
    var candidates = (paths || []).filter(function (path) {
      return /\.(bat|com|exe)$/i.test(path);
    }).sort(function (a, b) {
      var scoreDiff = scoreLaunchCandidate(b, hintName) - scoreLaunchCandidate(a, hintName);
      if (scoreDiff) return scoreDiff;
      return a.localeCompare(b);
    });
    return candidates.length ? candidates[0].replace(/\//g, '\\') : '';
  }

  function listLaunchCandidates(paths, sourceName, limit) {
    var hintName = guessProgramHintName(sourceName);
    return (paths || []).filter(function (path) {
      return /\.(bat|com|exe)$/i.test(path);
    }).sort(function (a, b) {
      var scoreDiff = scoreLaunchCandidate(b, hintName) - scoreLaunchCandidate(a, hintName);
      if (scoreDiff) return scoreDiff;
      return a.localeCompare(b);
    }).slice(0, Math.max(1, Number(limit || 12))).map(function (path) {
      return path.replace(/\//g, '\\');
    });
  }

  function rememberRecentProgram(entry) {
    var next = normalizeRecentPrograms([entry].concat((state && state.recentPrograms) || []).filter(function (item) {
      return item && item.profileId !== entry.profileId;
    }));
    state.recentPrograms = next;
  }

  function activateRecentProgram(profileId, options) {
    var recent = normalizeRecentPrograms((state && state.recentPrograms) || []);
    var match = recent.find(function (entry) { return entry.profileId === profileId; });
    if (!match) {
      appendLog('warn', 'Recent import record not found.');
      return Promise.resolve();
    }
    setProgramStorageSelection(match.targetDir, buildStorageRefFromSelection(match.targetDir));
    state.launchCommand = normalizeLaunchCommand(match.launchCommand);
    state.presetId = root.DosMachinePresets.get(match.presetId || 'dos-app').id;
    state.activeRecentProfileId = match.profileId;
    state.inspectorSection = 'program';
    state.inspectorOpen = true;
    state.focusView = false;
    match.lastUsedAt = Date.now();
    state.recentPrograms = normalizeRecentPrograms(recent);
    appendLog('', 'Switched active program to ' + (match.displayLabel || match.sourceLabel) + '.' + ((options && options.restart) ? ' Restarting now.' : ' Restart to apply it to C:\\APP.'));
    return saveState().then(function () {
      if (options && options.restart) {
        return startMachine('switch recent program').catch(function () {});
      }
    });
  }

  function forgetRecentProgram(profileId) {
    state.recentPrograms = normalizeRecentPrograms(((state && state.recentPrograms) || []).filter(function (entry) {
      return entry && entry.profileId !== profileId;
    }));
    if (state.activeRecentProfileId === profileId) {
      state.activeRecentProfileId = '';
    }
    if (recentEditDraft && recentEditDraft.profileId === profileId) {
      recentEditDraft = null;
      if (state.inspectorSection === 'recent-edit') {
        state.inspectorSection = 'program';
      }
    }
    appendLog('', 'Removed managed import from the recent list.');
    return saveState();
  }

  function openRecentEdit(profileId) {
    var recent = normalizeRecentPrograms((state && state.recentPrograms) || []);
    var match = recent.find(function (entry) { return entry.profileId === profileId; });
    if (!match) {
      appendLog('warn', 'Recent import record not found for editing.');
      return Promise.resolve();
    }
    recentEditDraft = {
      profileId: match.profileId,
      targetDir: match.targetDir,
      sourceLabel: match.sourceLabel,
      displayLabel: match.displayLabel,
      displayIcon: match.displayIcon,
      notes: match.notes || '',
      tags: match.tags || [],
      kind: match.kind,
      presetId: match.presetId,
      launchCommand: normalizeLaunchCommand(match.launchCommand),
      imageFilename: match.imageFilename || '',
      imageMeta: match.imageMeta || null,
      mountTarget: match.mountTarget || ((match.imageMeta && match.imageMeta.defaultTarget) || 'A'),
      bootMode: match.bootMode || 'browse'
    };
    state.inspectorSection = 'recent-edit';
    state.inspectorOpen = true;
    state.focusView = false;
    appendLog('', 'Editing recent import ' + (match.displayLabel || match.sourceLabel) + '.');
    return saveState();
  }

  function updateRecentEditDraftFromUi() {
    if (!recentEditDraft) return;
    recentEditDraft.displayLabel = normalizeDisplayLabel(
      ui.recentEditLabelInput.value,
      inferImportLabel(recentEditDraft.sourceLabel, recentEditDraft.launchCommand, recentEditDraft.targetDir)
    );
    recentEditDraft.displayIcon = normalizeDisplayIcon(
      ui.recentEditIconSelect.value,
      inferImportIcon(recentEditDraft.kind, recentEditDraft.imageMeta)
    );
    recentEditDraft.notes = normalizeProfileNotes(ui.recentEditNotesInput.value);
    recentEditDraft.tags = normalizeProfileTags(ui.recentEditTagsInput.value);
    recentEditDraft.presetId = ui.recentEditModeSelect.value || 'dos-app';
    if (recentEditDraft.kind === 'image') {
      recentEditDraft.mountTarget = ui.recentEditMountTarget.value === 'D' ? 'D' : 'A';
      recentEditDraft.bootMode = ui.recentEditBootMode.value || 'browse';
      recentEditDraft.launchCommand = buildImageLaunchCommand(recentEditDraft.imageFilename, {
        mountTarget: recentEditDraft.mountTarget,
        bootMode: recentEditDraft.bootMode,
        imageMeta: recentEditDraft.imageMeta
      });
      if (ui.recentEditLaunchInput.value !== recentEditDraft.launchCommand) {
        ui.recentEditLaunchInput.value = recentEditDraft.launchCommand;
      }
    } else {
      recentEditDraft.launchCommand = normalizeLaunchCommand(ui.recentEditLaunchInput.value);
    }
  }

  function applyRecentEditDraft(options) {
    var recent;
    var match;
    if (!recentEditDraft) {
      appendLog('warn', 'There is no recent import edit to save.');
      return Promise.resolve();
    }
    updateRecentEditDraftFromUi();
    recent = normalizeRecentPrograms((state && state.recentPrograms) || []);
    match = recent.find(function (entry) { return entry.profileId === recentEditDraft.profileId; });
    if (!match) {
      appendLog('warn', 'Recent import record not found.');
      return Promise.resolve();
    }
    match.displayLabel = recentEditDraft.displayLabel;
    match.displayIcon = recentEditDraft.displayIcon;
    match.notes = recentEditDraft.notes;
    match.tags = recentEditDraft.tags;
    match.presetId = recentEditDraft.presetId;
    match.launchCommand = normalizeLaunchCommand(recentEditDraft.launchCommand);
    match.mountTarget = recentEditDraft.mountTarget || '';
    match.bootMode = recentEditDraft.bootMode || '';
    match.lastUsedAt = match.lastUsedAt || Date.now();
    state.recentPrograms = normalizeRecentPrograms(recent);
    if (state.activeRecentProfileId === match.profileId) {
      state.launchCommand = normalizeLaunchCommand(match.launchCommand);
      state.presetId = root.DosMachinePresets.get(match.presetId || 'dos-app').id;
      appendLog('', 'Updated the active program settings from the recent import editor.');
    }
    if (options && options.restart) {
      setProgramStorageSelection(match.targetDir, buildStorageRefFromSelection(match.targetDir));
      state.launchCommand = normalizeLaunchCommand(match.launchCommand);
      state.presetId = root.DosMachinePresets.get(match.presetId || 'dos-app').id;
      state.activeRecentProfileId = match.profileId;
    }
    appendLog('', 'Saved recent import settings for ' + (match.displayLabel || match.sourceLabel) + '.');
    return saveState().then(function () {
      if (options && options.restart) {
        return startMachine('apply recent import edit').catch(function () {});
      }
      updateUi();
    });
  }

  function duplicateRecentProgram(profileId) {
    var recent = normalizeRecentPrograms((state && state.recentPrograms) || []);
    var match = recent.find(function (entry) { return entry.profileId === profileId; });
    var duplicate;
    if (!match) {
      appendLog('warn', 'Recent import record not found for duplication.');
      return Promise.resolve();
    }
    duplicate = {
      profileId: createProfileId((match.displayLabel || match.sourceLabel || 'profile') + '-copy'),
      targetDir: match.targetDir,
      sourceLabel: match.sourceLabel,
      displayLabel: normalizeDisplayLabel((match.displayLabel || match.sourceLabel || 'Imported Program') + ' Copy', match.sourceLabel),
      displayIcon: match.displayIcon,
      notes: match.notes || '',
      tags: match.tags || [],
      kind: match.kind,
      launchCommand: normalizeLaunchCommand(match.launchCommand),
      presetId: root.DosMachinePresets.get(match.presetId || 'dos-app').id,
      imageFilename: match.imageFilename || '',
      imageMeta: match.imageMeta || null,
      mountTarget: match.mountTarget || '',
      bootMode: match.bootMode || '',
      addedAt: Date.now(),
      lastUsedAt: Date.now()
    };
    rememberRecentProgram(duplicate);
    appendLog('', 'Created a duplicate profile for ' + (match.displayLabel || match.sourceLabel) + '.');
    return openRecentEdit(duplicate.profileId);
  }

  function deleteManagedProgram(profileId) {
    var recent = normalizeRecentPrograms((state && state.recentPrograms) || []);
    var match = recent.find(function (entry) { return entry.profileId === profileId; });
    var targetDir;
    var affectedIds;
    var currentWasDeleted;
    if (!match) {
      appendLog('warn', 'Managed import record not found for deletion.');
      return Promise.resolve();
    }
    targetDir = match.targetDir;
    if (!root.confirm('Delete the managed import from disk?\n\n' + targetDir + '\n\nAll recent profiles pointing to this folder will be removed.')) {
      return Promise.resolve();
    }
    affectedIds = recent.filter(function (entry) { return entry.targetDir === targetDir; }).map(function (entry) { return entry.profileId; });
    currentWasDeleted = state.programDir === targetDir;
    return root.DosMachineHost.vfs.delete(targetDir).then(function () {
      state.recentPrograms = normalizeRecentPrograms(recent.filter(function (entry) {
        return entry.targetDir !== targetDir;
      }));
      if (recentEditDraft && recentEditDraft.targetDir === targetDir) {
        recentEditDraft = null;
      }
      if (zipImportDraft && zipImportDraft.targetDir === targetDir) {
        zipImportDraft = null;
      }
      if (importDraft && importDraft.targetDir === targetDir) {
        importDraft = null;
      }
      if (affectedIds.indexOf(state.activeRecentProfileId) !== -1) {
        state.activeRecentProfileId = '';
      }
      if (currentWasDeleted) {
        setProgramStorageSelection('', null);
        state.launchCommand = '';
        state.presetId = 'dos-app';
        appendLog('warn', 'The active managed program was deleted from disk. Restart to clear it from C:\\APP.');
      }
      state.inspectorSection = 'program';
      appendLog('', 'Deleted managed import folder ' + targetDir + ' from disk.');
      return saveState();
    }).catch(function (err) {
      appendLog('error', err.message || 'Managed import delete failed.');
    });
  }

  function getProfileSettingsSnapshot() {
    return {
      presetId: state.presetId,
      sharedDir: state.sharedDir,
      sharedDirRef: cloneStorageRef(state.sharedDirRef),
      programDir: state.programDir,
      programDirRef: cloneStorageRef(state.programDirRef),
      launchCommand: state.launchCommand,
      scaleMode: state.scaleMode,
      viewportMode: normalizeViewportMode(state.viewportMode),
      mouseMode: normalizeMouseMode(state.mouseMode),
      gamepadMode: normalizeGamepadMode(state.gamepadMode),
      keyboardPadEnabled: isKeyboardPadEnabled(state.keyboardPadEnabled),
      keyboardPadMap: normalizeKeyboardPadMap(state.keyboardPadMap),
      renderOutput: state.renderOutput || 'surface',
      renderScaler: state.renderScaler || 'none',
      cpuPreset: state.cpuPreset || 'auto',
      cpuCore: state.cpuCore || 'auto',
      xms: state.xms !== false,
      ems: state.ems !== false,
      umb: state.umb !== false,
      audioEnabled: state.audioEnabled !== false,
      sbType: state.sbType || 'sb16',
      gus: state.gus === true,
      pcSpeaker: state.pcSpeaker !== false,
      mpu401: state.mpu401 || 'intelligent',
      graphicsMachine: state.graphicsMachine || 'svga_s3',
      frameskip: Number(state.frameskip || 0),
      ipxEnabled: state.ipxEnabled === true,
      ipxBackendHost: normalizeIpxBackendHost(state.ipxBackendHost),
      ipxRoom: normalizeIpxRoom(state.ipxRoom),
      aspectCorrection: state.aspectCorrection === true,
      crtOverlay: state.crtOverlay !== false,
      crtMode: normalizeCrtMode(state.crtMode)
    };
  }

  function sanitizeProfileSettings(input) {
    var defaults = root.DosMachineConfigStore.defaults || {};
    var source = input && typeof input === 'object' ? input : {};
    var next = {};

    next.presetId = root.DosMachinePresets.get(source.presetId || defaults.presetId).id;
    next.sharedDir = normalizeStorageSelection(
      typeof source.sharedDir === 'string' && source.sharedDir ? source.sharedDir : defaults.sharedDir,
      defaults.sharedDir
    );
    next.sharedDirRef = normalizeStorageRef(source.sharedDirRef, next.sharedDir);
    next.programDir = normalizeStorageSelection(typeof source.programDir === 'string' ? source.programDir : defaults.programDir, defaults.programDir);
    next.programDirRef = normalizeStorageRef(source.programDirRef, next.programDir);
    next.launchCommand = normalizeLaunchCommand(source.launchCommand || defaults.launchCommand);
    next.scaleMode = source.scaleMode === 'smooth' ? 'smooth' : 'pixelated';
    next.viewportMode = normalizeViewportMode(source.viewportMode || defaults.viewportMode);
    next.mouseMode = normalizeMouseMode(source.mouseMode || defaults.mouseMode);
    next.gamepadMode = normalizeGamepadMode(source.gamepadMode || defaults.gamepadMode);
    next.keyboardPadEnabled = source.keyboardPadEnabled === true;
    next.keyboardPadMap = normalizeKeyboardPadMap(source.keyboardPadMap || defaults.keyboardPadMap);
    next.renderOutput = /^(surface|overlay|opengl|openglnb|ddraw)$/i.test(String(source.renderOutput || '')) ? String(source.renderOutput).toLowerCase() : (defaults.renderOutput || 'surface');
    next.renderScaler = /^(none|normal2x|normal3x|advmame2x|advmame3x|hq2x|hq3x|tv2x|scan2x)$/i.test(String(source.renderScaler || '')) ? String(source.renderScaler).toLowerCase() : (defaults.renderScaler || 'none');
    next.cpuPreset = /^(auto|slow|normal|fast)$/.test(String(source.cpuPreset || '')) ? String(source.cpuPreset) : (defaults.cpuPreset || 'auto');
    next.cpuCore = /^(auto|dynamic|normal|simple)$/.test(String(source.cpuCore || '')) ? String(source.cpuCore) : (defaults.cpuCore || 'auto');
    next.xms = source.xms !== false;
    next.ems = source.ems !== false;
    next.umb = source.umb !== false;
    next.audioEnabled = source.audioEnabled !== false;
    next.sbType = /^(none|sb1|sb2|sbpro1|sbpro2|sb16)$/i.test(String(source.sbType || '')) ? String(source.sbType).toLowerCase() : (defaults.sbType || 'sb16');
    next.gus = source.gus === true;
    next.pcSpeaker = source.pcSpeaker !== false;
    next.mpu401 = /^(none|uart|intelligent)$/i.test(String(source.mpu401 || '')) ? String(source.mpu401).toLowerCase() : (defaults.mpu401 || 'intelligent');
    next.graphicsMachine = /^(svga_s3|vesa_nolfb|vgaonly|ega|cga|tandy|hercules)$/i.test(String(source.graphicsMachine || '')) ? String(source.graphicsMachine).toLowerCase() : (defaults.graphicsMachine || 'svga_s3');
    next.frameskip = Math.max(0, Math.min(5, Math.round(Number(source.frameskip == null ? defaults.frameskip : source.frameskip) || 0)));
    next.ipxEnabled = source.ipxEnabled === true;
    next.ipxBackendName = deriveIpxBackendName(source.ipxBackendHost || defaults.ipxBackendHost);
    next.ipxBackendHost = normalizeIpxBackendHost(source.ipxBackendHost || defaults.ipxBackendHost);
    next.ipxRoom = normalizeIpxRoom(source.ipxRoom || defaults.ipxRoom);
    next.aspectCorrection = source.aspectCorrection === true;
    next.crtOverlay = source.crtOverlay !== false;
    next.crtMode = normalizeCrtMode(source.crtMode || defaults.crtMode);
    return next;
  }

  function sanitizeRecentProfile(input) {
    var source = input && typeof input === 'object' ? input : {};
    var imageMeta = source.imageMeta && typeof source.imageMeta === 'object' ? {
      label: String(source.imageMeta.label || ''),
      mountType: String(source.imageMeta.mountType || ''),
      defaultTarget: String(source.imageMeta.defaultTarget || ''),
      bootable: !!source.imageMeta.bootable
    } : null;
    var kind = String(source.kind || 'zip');
    var next = {
      profileId: createProfileId(source.displayLabel || source.sourceLabel || source.targetDir || 'profile'),
      targetDir: String(source.targetDir || ''),
      sourceLabel: String(source.sourceLabel || basename(source.targetDir) || 'Imported Program'),
      displayLabel: normalizeDisplayLabel(source.displayLabel, source.sourceLabel || basename(source.targetDir) || 'Imported Program'),
      displayIcon: normalizeDisplayIcon(source.displayIcon, inferImportIcon(kind, imageMeta)),
      notes: normalizeProfileNotes(source.notes),
      tags: normalizeProfileTags(source.tags),
      kind: kind === 'image' ? 'image' : 'zip',
      launchCommand: normalizeLaunchCommand(source.launchCommand || ''),
      presetId: root.DosMachinePresets.get(source.presetId || 'dos-app').id,
      imageFilename: source.imageFilename ? String(source.imageFilename) : '',
      imageMeta: imageMeta,
      mountTarget: source.mountTarget ? String(source.mountTarget) : '',
      bootMode: source.bootMode ? String(source.bootMode) : '',
      addedAt: Date.now(),
      lastUsedAt: Date.now()
    };
    if (!next.targetDir) {
      throw new Error('Recent profile is missing targetDir.');
    }
    return next;
  }

  function exportProfile() {
    var payload = {
      format: PROFILE_FORMAT,
      exportedAt: new Date().toISOString(),
      appVersion: APP_TITLE.replace('Vellum DOS Machine v', ''),
      settings: getProfileSettingsSnapshot()
    };
    return root.DosMachineHost.fileDialog.saveText(
      JSON.stringify(payload, null, 2),
      'vellum-dos-machine-profile.json',
      {
        recentApp: 'dos-machine',
        title: 'Export DOS Machine Profile',
        message: 'Save the current DOS machine configuration as a JSON profile.'
      }
    ).then(function (result) {
      if (!result || !result.saved) return;
      appendLog('', 'Profile exported to ' + (result.path || result.filename || result.dest || 'selected destination') + '.');
    }).catch(function (err) {
      appendLog('error', err.message || 'Profile export failed.');
    });
  }

  function importProfile() {
    return root.DosMachineHost.fileDialog.openText({
      recentApp: 'dos-machine',
      title: 'Import DOS Machine Profile',
      message: 'Choose a DOS machine profile JSON file to load.'
    }).then(function (result) {
      var parsed;
      var settings;
      if (!result || !result.loaded || !result.content) return;
      parsed = JSON.parse(String(result.content || ''));
      if (parsed.format && parsed.format !== PROFILE_FORMAT) {
        throw new Error('Unsupported DOS machine profile format.');
      }
      settings = sanitizeProfileSettings(parsed.settings || parsed);
      importDraft = null;
      state = Object.assign({}, state, settings, {
        inspectorSection: 'program',
        inspectorOpen: true,
        focusView: false
      });
      appendLog('', 'Profile imported from ' + (result.filename || 'selected file') + '. Restart to apply machine changes.');
      return saveState();
    }).catch(function (err) {
      appendLog('error', err.message || 'Profile import failed.');
    });
  }

  function exportRecentProfile(profileId) {
    var recent = normalizeRecentPrograms((state && state.recentPrograms) || []);
    var match = recent.find(function (entry) { return entry.profileId === profileId; });
    var payload;
    if (!match) {
      appendLog('warn', 'Recent profile not found for export.');
      return Promise.resolve();
    }
    payload = {
      format: RECENT_PROFILE_FORMAT,
      exportedAt: new Date().toISOString(),
      appVersion: APP_TITLE.replace('Vellum DOS Machine v', ''),
      profile: {
        targetDir: match.targetDir,
        sourceLabel: match.sourceLabel,
        displayLabel: match.displayLabel,
        displayIcon: match.displayIcon,
        notes: match.notes || '',
        tags: match.tags || [],
        kind: match.kind,
        launchCommand: match.launchCommand,
        presetId: match.presetId,
        imageFilename: match.imageFilename || '',
        imageMeta: match.imageMeta || null,
        mountTarget: match.mountTarget || '',
        bootMode: match.bootMode || ''
      }
    };
    return root.DosMachineHost.fileDialog.saveText(
      JSON.stringify(payload, null, 2),
      safeSlug(match.displayLabel || match.sourceLabel || 'recent-profile') + '-profile.json',
      {
        recentApp: 'dos-machine',
        title: 'Export Recent DOS Profile',
        message: 'Save one recent DOS launch profile as a JSON file.'
      }
    ).then(function (result) {
      if (!result || !result.saved) return;
      appendLog('', 'Recent profile exported to ' + (result.path || result.filename || result.dest || 'selected destination') + '.');
    }).catch(function (err) {
      appendLog('error', err.message || 'Recent profile export failed.');
    });
  }

  function importRecentProfile() {
    return root.DosMachineHost.fileDialog.openText({
      recentApp: 'dos-machine',
      title: 'Import Recent DOS Profile',
      message: 'Choose one recent DOS profile JSON file to import.'
    }).then(function (result) {
      var parsed;
      var entry;
      if (!result || !result.loaded || !result.content) return;
      parsed = JSON.parse(String(result.content || ''));
      if (parsed.format && parsed.format !== RECENT_PROFILE_FORMAT) {
        throw new Error('Unsupported recent DOS profile format.');
      }
      entry = sanitizeRecentProfile(parsed.profile || parsed);
      rememberRecentProgram(entry);
      recentEditDraft = {
        profileId: entry.profileId,
        targetDir: entry.targetDir,
        sourceLabel: entry.sourceLabel,
        displayLabel: entry.displayLabel,
        displayIcon: entry.displayIcon,
        notes: entry.notes,
        tags: entry.tags,
        kind: entry.kind,
        presetId: entry.presetId,
        launchCommand: entry.launchCommand,
        imageFilename: entry.imageFilename || '',
        imageMeta: entry.imageMeta || null,
        mountTarget: entry.mountTarget || ((entry.imageMeta && entry.imageMeta.defaultTarget) || 'A'),
        bootMode: entry.bootMode || 'browse'
      };
      state.inspectorSection = 'recent-edit';
      state.inspectorOpen = true;
      state.focusView = false;
      appendLog('', 'Recent profile imported from ' + (result.filename || 'selected file') + '.');
      if (!entry.targetDir) {
        appendLog('warn', 'Imported recent profile has no managed target folder.');
      }
      return saveState();
    }).catch(function (err) {
      appendLog('error', err.message || 'Recent profile import failed.');
    });
  }

  function importZipProgram() {
    return root.DosMachineHost.fileDialog.openBinary({
      recentApp: 'dos-machine',
      title: 'Import DOS Program ZIP',
      message: 'Choose a ZIP or .jsdos file to import into a managed DOS program folder.',
      accept: '.zip,.jsdos,application/zip,application/octet-stream'
    }).then(function (result) {
      var zipBytes;
      var candidates = [];
      if (!result || result.success === false || !result.loaded) return;
      zipBytes = root.DosMachineHost.util.decodeBase64ToBytes(String(result.content || '').trim());
      if (!zipBytes.length) {
        throw new Error('ZIP file was empty.');
      }
      appendLog('', 'Preparing ZIP program ' + (result.filename || 'selected file') + ' for review.');
      return root.JSZip.loadAsync(zipBytes).then(function (zip) {
        var targetDir = buildManagedImportDir('zip', result.filename || 'program.zip');
        var entries = [];
        var tasks = [];
        zip.forEach(function (relativePath, zipEntry) {
          var cleanPath = sanitizeImportRelativePath(relativePath);
          if (zipEntry.dir) return;
          if (!cleanPath || cleanPath.indexOf('.jsdos/') === 0) return;
          tasks.push(zipEntry.async('uint8array').then(function (bytes) {
            entries.push({ relativePath: cleanPath, bytes: bytes });
            candidates.push(cleanPath);
          }));
        });
        return Promise.all(tasks).then(function () {
          var sortedCandidates = listLaunchCandidates(candidates, result.filename || targetDir, 14);
          var guessedLaunch = sortedCandidates[0] || '';
          zipImportDraft = {
            kind: 'zip',
            sourceLabel: result.filename || 'Selected ZIP',
            targetDir: targetDir,
            summary: entries.length + ' file(s), ' + formatBytes(entries.reduce(function (sum, entry) { return sum + Number(entry.bytes && entry.bytes.length || 0); }, 0)) + ' ready to extract into a managed program folder.',
            presetId: 'dos-app',
            displayLabel: inferImportLabel(result.filename || '', guessedLaunch, targetDir),
            displayIcon: normalizeDisplayIcon('APP', 'APP'),
            launchCommand: guessedLaunch || '',
            candidates: sortedCandidates,
            entries: entries
          };
          importDraft = null;
          if (guessedLaunch) appendLog('', 'Launch script guessed as ' + guessedLaunch + '. Review it before extraction.');
          else appendLog('warn', 'No launch script was guessed. Set it before extraction.');
          appendLog('', 'ZIP Import Review is ready. Extraction will not happen until you apply it.');
          state.inspectorSection = 'zip-import';
          state.inspectorOpen = true;
          state.focusView = false;
          return saveState();
        });
      });
    }).catch(function (err) {
      appendLog('error', err.message || 'ZIP import failed.');
    });
  }

  function updateZipImportDraftFromUi() {
    if (!zipImportDraft) return;
    zipImportDraft.displayLabel = normalizeDisplayLabel(
      ui.zipLabelInput.value,
      inferImportLabel(zipImportDraft.sourceLabel, zipImportDraft.launchCommand, zipImportDraft.targetDir)
    );
    zipImportDraft.displayIcon = normalizeDisplayIcon(ui.zipIconSelect.value, inferImportIcon('zip'));
    zipImportDraft.presetId = ui.zipModeSelect.value || 'dos-app';
    zipImportDraft.launchCommand = normalizeLaunchCommand(ui.zipLaunchInput.value);
  }

  function openZipImportReview() {
    state.inspectorSection = 'zip-import';
    state.inspectorOpen = true;
    state.focusView = false;
    if (!zipImportDraft) {
      appendLog('warn', 'No pending ZIP import review is available. Import a ZIP first.');
    }
    return saveState();
  }

  function clearZipImportDraft() {
    if (!zipImportDraft) {
      appendLog('warn', 'There is no pending ZIP import to clear.');
      return Promise.resolve();
    }
    zipImportDraft = null;
    if (state.inspectorSection === 'zip-import') {
      state.inspectorSection = 'program';
    }
    appendLog('', 'Cleared the pending ZIP import review.');
    return saveState();
  }

  function applyZipImportDraft(options) {
    if (!zipImportDraft) {
      appendLog('warn', 'There is no pending ZIP import to apply.');
      return Promise.resolve();
    }
    updateZipImportDraftFromUi();
    appendLog('', 'Extracting ZIP import into ' + zipImportDraft.targetDir + '.');
    return writeManagedImport(zipImportDraft.targetDir, zipImportDraft.entries || []).then(function (summary) {
      setProgramStorageSelection(zipImportDraft.targetDir, buildStorageRefFromSelection(zipImportDraft.targetDir));
      state.launchCommand = normalizeLaunchCommand(zipImportDraft.launchCommand);
      state.presetId = zipImportDraft.presetId || 'dos-app';
      state.inspectorSection = 'program';
      state.inspectorOpen = true;
      state.focusView = false;
      state.lastImportAt = Date.now();
      state.lastImportSummary = summary.fileCount + ' file(s) extracted into ' + zipImportDraft.targetDir;
      appendLog('', summary.fileCount + ' file(s) imported into ' + zipImportDraft.targetDir + '.');
      if (state.launchCommand) appendLog('', 'Launch script saved from ZIP Import Review.');
      else appendLog('warn', 'ZIP import applied without a launch script.');
      var zipRecentEntry = {
        profileId: createProfileId(zipImportDraft.displayLabel || zipImportDraft.sourceLabel || 'zip-import'),
        targetDir: state.programDir,
        sourceLabel: zipImportDraft.sourceLabel,
        displayLabel: zipImportDraft.displayLabel,
        displayIcon: zipImportDraft.displayIcon,
        notes: '',
        tags: [],
        kind: 'zip',
        launchCommand: state.launchCommand,
        presetId: state.presetId,
        addedAt: Date.now(),
        lastUsedAt: Date.now()
      };
      rememberRecentProgram(zipRecentEntry);
      state.activeRecentProfileId = zipRecentEntry.profileId;
      zipImportDraft = null;
      return saveState().then(function () {
        if (options && options.restart) {
          return startMachine('apply zip import').catch(function () {});
        }
        updateUi();
      });
    }).catch(function (err) {
      appendLog('error', err.message || 'ZIP extraction failed.');
    });
  }

  function importDiskImage() {
    return root.DosMachineHost.fileDialog.openBinary({
      recentApp: 'dos-machine',
      title: 'Import DOS Disk / Image',
      message: 'Choose an image file to store under C:\\APP for manual DOS use.',
      accept: '.img,.ima,.iso,.bin,.cue,.flp,.vfd,application/octet-stream'
    }).then(function (result) {
      var bytes;
      var targetDir;
      var filename;
      var files;
      var imageMeta;
      if (!result || result.success === false || !result.loaded) return;
      bytes = root.DosMachineHost.util.decodeBase64ToBytes(String(result.content || '').trim());
      if (!bytes.length) {
        throw new Error('Disk/image file was empty.');
      }
      filename = String(result.filename || 'DISK.IMG').replace(/^.*[\\/]/, '');
      imageMeta = classifyImageImport(filename);
      targetDir = buildManagedImportDir('image', filename);
      files = [
        { relativePath: filename, bytes: bytes },
        { relativePath: 'IMPORT.TXT', bytes: buildImageImportGuide(filename) }
      ];
      appendLog('', 'Importing disk/image ' + filename + '.');
      return writeManagedImport(targetDir, files).then(function (summary) {
        appendLog('', summary.fileCount + ' file(s) imported into ' + targetDir + '.');
        importDraft = {
          kind: 'image',
          isImage: true,
          imageFilename: filename,
          imageMeta: imageMeta,
          sourceLabel: filename,
          targetDir: targetDir,
          summary: summary.fileCount + ' file(s), ' + formatBytes(summary.totalBytes) + ' stored as a managed ' + imageMeta.label.toLowerCase() + ' import.',
          presetId: 'dos-app',
          displayLabel: inferImportLabel(filename, '', targetDir),
          displayIcon: inferImportIcon('image', imageMeta),
          mountTarget: imageMeta.defaultTarget,
          bootMode: imageMeta.bootable ? 'browse' : 'browse',
          launchCommand: buildImageLaunchCommand(filename, {
            mountTarget: imageMeta.defaultTarget,
            bootMode: 'browse',
            imageMeta: imageMeta
          })
        };
        zipImportDraft = null;
        appendLog('', 'Disk/image stored in a managed program folder. Confirm the mount behavior in Import Setup.');
        state.inspectorSection = 'import';
        state.inspectorOpen = true;
        state.focusView = false;
        return saveState();
      });
    }).catch(function (err) {
      appendLog('error', err.message || 'Disk/image import failed.');
    });
  }

  function updateImportDraftFromUi() {
    if (!importDraft) return;
    importDraft.displayLabel = normalizeDisplayLabel(
      ui.importLabelInput.value,
      inferImportLabel(importDraft.sourceLabel, importDraft.launchCommand, importDraft.targetDir)
    );
    importDraft.displayIcon = normalizeDisplayIcon(ui.importIconSelect.value, inferImportIcon(importDraft.kind, importDraft.imageMeta));
    importDraft.presetId = ui.importModeSelect.value || 'dos-app';
    if (importDraft.isImage) {
      importDraft.mountTarget = ui.importMountTarget.value === 'D' ? 'D' : 'A';
      importDraft.bootMode = ui.importBootMode.value || 'browse';
      importDraft.launchCommand = buildImageLaunchCommand(importDraft.imageFilename, {
        mountTarget: importDraft.mountTarget,
        bootMode: importDraft.bootMode,
        imageMeta: importDraft.imageMeta
      });
      if (ui.importLaunchInput.value !== importDraft.launchCommand) {
        ui.importLaunchInput.value = importDraft.launchCommand;
      }
    } else {
      importDraft.launchCommand = normalizeLaunchCommand(ui.importLaunchInput.value);
    }
  }

  function openImportSetup() {
    state.inspectorSection = zipImportDraft ? 'zip-import' : 'import';
    state.inspectorOpen = true;
    state.focusView = false;
    if (!zipImportDraft && !importDraft) {
      appendLog('warn', 'No pending import setup is available. Import a ZIP or disk image first.');
    }
    return saveState();
  }

  function applyImportDraft(options) {
    if (!importDraft) {
      appendLog('warn', 'There is no pending import setup to apply.');
      return Promise.resolve();
    }
    importDraft.presetId = ui.importModeSelect.value || 'dos-app';
    if (importDraft.isImage) {
      importDraft.mountTarget = ui.importMountTarget.value === 'D' ? 'D' : 'A';
      importDraft.bootMode = ui.importBootMode.value || 'browse';
      importDraft.launchCommand = normalizeLaunchCommand(ui.importLaunchInput.value);
    } else {
      importDraft.launchCommand = normalizeLaunchCommand(ui.importLaunchInput.value);
    }
    setProgramStorageSelection(importDraft.targetDir, buildStorageRefFromSelection(importDraft.targetDir));
    state.launchCommand = normalizeLaunchCommand(importDraft.launchCommand);
    state.presetId = importDraft.presetId || 'dos-app';
    state.inspectorSection = 'program';
    state.inspectorOpen = true;
    state.focusView = false;
    appendLog('', 'Import setup applied. Active program folder is now ' + state.programDir + '.');
    if (state.launchCommand) {
      appendLog('', 'Launch script updated from Import Setup.');
    } else {
      appendLog('warn', 'Import setup applied without a launch script.');
    }
    if (importDraft.isImage && state.presetId === 'full-machine') {
      appendLog('warn', 'Full DOS Machine still drops to the shell first. Use DOS App mode if you want the image startup script to run automatically.');
    }
    var importRecentEntry = {
      profileId: createProfileId(importDraft.displayLabel || importDraft.sourceLabel || 'managed-import'),
      targetDir: state.programDir,
      sourceLabel: importDraft.sourceLabel,
      displayLabel: importDraft.displayLabel,
      displayIcon: importDraft.displayIcon,
      notes: '',
      tags: [],
      kind: importDraft.kind,
      launchCommand: state.launchCommand,
      presetId: state.presetId,
      imageFilename: importDraft.imageFilename || '',
      imageMeta: importDraft.imageMeta || null,
      mountTarget: importDraft.mountTarget || '',
      bootMode: importDraft.bootMode || '',
      addedAt: Date.now(),
      lastUsedAt: Date.now()
    };
    rememberRecentProgram(importRecentEntry);
    state.activeRecentProfileId = importRecentEntry.profileId;
    importDraft = null;
    return saveState().then(function () {
      if (options && options.restart) {
        return startMachine('apply import setup').catch(function () {});
      }
      updateUi();
    });
  }

  function syncThenRestart() {
    if (!runtime || !runtime.ci) {
      return startMachine('sync then restart').catch(function () {});
    }
    appendLog('', 'Syncing shared files before restart.');
    return syncNow().then(function () {
      return startMachine('sync then restart');
    }).catch(function () {});
  }

  function stopAndSync() {
    if (!runtime || !runtime.ci) {
      appendLog('warn', 'Stop and Sync skipped because the emulator is not running.');
      return Promise.resolve();
    }
    appendLog('', 'Syncing shared files before stop.');
    return syncNow().then(function () {
      return runtime.stop().then(function () {
        appendLog('', 'Machine stopped after sync.');
        updateUi();
      });
    }).catch(function () {});
  }

  function getInspectorTitle(section) {
    switch (section) {
      case 'program': return 'Program Setup';
      case 'recent-edit': return 'Edit Recent Import';
      case 'zip-import': return 'ZIP Import Review';
      case 'import': return 'Import Setup';
      case 'storage': return 'Shared Storage';
      case 'display': return 'Display & Mode';
      case 'compatibility': return 'Compatibility';
      case 'session': return 'Session';
      case 'keyboard': return 'Keyboard Tips';
      case 'about': return 'About';
      default: return 'Inspector';
    }
  }

  function getMachineHint(preset) {
    if (preset.id === 'full-machine') return 'Full DOS Machine';
    if (state.programDir && state.launchCommand) return 'DOS App: auto-launch from C:\\APP';
    if (state.programDir) return 'DOS App: no launch script';
    return 'DOS App: shell only';
  }

  function updateWindowTitle() {
    var preset = root.DosMachinePresets.get(state.presetId);
    var suffix = preset.id === 'full-machine' ? 'Full DOS Machine' : (state.programDir ? basename(state.programDir) : 'DOS App');
    root.DosMachineHost.window.setTitle(APP_TITLE + ' - ' + suffix).catch(function () {});
  }

  function bindMenuActionButtons(scope, onActivate) {
    (scope || document).querySelectorAll('.menu-action').forEach(function (action) {
      if (action.getAttribute('data-menu-bound') === '1') return;
      action.setAttribute('data-menu-bound', '1');
      action.addEventListener('click', function (e) {
        e.stopPropagation();
        document.querySelectorAll('.menu-dropdown').forEach(function (d) { d.classList.remove('show'); });
        document.querySelectorAll('.menu-item').forEach(function (mi) { mi.classList.remove('active'); });
        if (typeof onActivate === 'function') onActivate();
        handleMenuAction(action.getAttribute('data-action'), action);
      });
    });
  }

  function getCompatibilitySignature() {
    return JSON.stringify({
      presetId: state.presetId,
      cpuPreset: state.cpuPreset || 'auto',
      cpuCore: state.cpuCore || 'auto',
      xms: state.xms !== false,
      ems: state.ems !== false,
      umb: state.umb !== false,
      audioEnabled: state.audioEnabled !== false,
      sbType: state.sbType || 'sb16',
      gus: state.gus === true,
      pcSpeaker: state.pcSpeaker !== false,
      mpu401: state.mpu401 || 'intelligent',
      graphicsMachine: state.graphicsMachine || 'svga_s3',
      renderOutput: state.renderOutput || 'surface',
      renderScaler: state.renderScaler || 'none',
      frameskip: Number(state.frameskip || 0),
      aspectCorrection: state.aspectCorrection === true,
      ipxEnabled: state.ipxEnabled === true,
      ipxBackendHost: normalizeIpxBackendHost(state.ipxBackendHost),
      ipxRoom: normalizeIpxRoom(state.ipxRoom)
    });
  }

  function setBusy(nextBusy) {
    busy = !!nextBusy;
    document.querySelectorAll('.inspector-action').forEach(function (node) {
      node.disabled = busy;
    });
  }

  function updateUi() {
    var preset = root.DosMachinePresets.get(state.presetId);
    var recentPrograms = normalizeRecentPrograms(state.recentPrograms);

    ui.presetSelect.value = preset.id;
    ui.presetDescription.textContent = preset.description;
    ui.sharedPathDisplay.textContent = state.sharedDir || 'home:/Documents/DOS Shared';
    ui.programPathDisplay.textContent = state.programDir || 'No program folder selected.';
    if (ui.launchCommandInput.value !== state.launchCommand) {
      ui.launchCommandInput.value = state.launchCommand;
    }
    if (recentEditDraft) {
      ui.recentEditSourceDisplay.textContent = recentEditDraft.sourceLabel || 'No recent import selected.';
      ui.recentEditTargetDisplay.textContent = recentEditDraft.targetDir || 'No recent import selected.';
      if (ui.recentEditLabelInput.value !== (recentEditDraft.displayLabel || '')) {
        ui.recentEditLabelInput.value = recentEditDraft.displayLabel || '';
      }
      ui.recentEditIconSelect.value = recentEditDraft.displayIcon || inferImportIcon(recentEditDraft.kind, recentEditDraft.imageMeta);
      if (ui.recentEditTagsInput.value !== formatProfileTags(recentEditDraft.tags || [])) {
        ui.recentEditTagsInput.value = formatProfileTags(recentEditDraft.tags || []);
      }
      if (ui.recentEditNotesInput.value !== (recentEditDraft.notes || '')) {
        ui.recentEditNotesInput.value = recentEditDraft.notes || '';
      }
      ui.recentEditModeSelect.value = recentEditDraft.presetId || 'dos-app';
      ui.recentEditMountRow.classList.toggle('hidden', recentEditDraft.kind !== 'image');
      ui.recentEditBootRow.classList.toggle('hidden', recentEditDraft.kind !== 'image');
      ui.recentEditMountTarget.value = recentEditDraft.mountTarget || 'A';
      ui.recentEditBootMode.value = recentEditDraft.bootMode || 'browse';
      if (recentEditDraft.kind === 'image') {
        var recentBootOption = ui.recentEditBootMode.querySelector('option[value="boot-image"]');
        if (recentBootOption) recentBootOption.disabled = !recentEditDraft.imageMeta || !recentEditDraft.imageMeta.bootable;
        if ((!recentEditDraft.imageMeta || !recentEditDraft.imageMeta.bootable) && ui.recentEditBootMode.value === 'boot-image') {
          ui.recentEditBootMode.value = 'browse';
        }
      }
      if (ui.recentEditLaunchInput.value !== (recentEditDraft.launchCommand || '')) {
        ui.recentEditLaunchInput.value = recentEditDraft.launchCommand || '';
      }
    } else {
      ui.recentEditSourceDisplay.textContent = 'No recent import selected.';
      ui.recentEditTargetDisplay.textContent = 'No recent import selected.';
      if (ui.recentEditLabelInput.value) ui.recentEditLabelInput.value = '';
      ui.recentEditIconSelect.value = 'APP';
      if (ui.recentEditTagsInput.value) ui.recentEditTagsInput.value = '';
      if (ui.recentEditNotesInput.value) ui.recentEditNotesInput.value = '';
      ui.recentEditModeSelect.value = 'dos-app';
      ui.recentEditMountRow.classList.add('hidden');
      ui.recentEditBootRow.classList.add('hidden');
      ui.recentEditMountTarget.value = 'A';
      ui.recentEditBootMode.value = 'browse';
      if (ui.recentEditLaunchInput.value) ui.recentEditLaunchInput.value = '';
      var editBootOption = ui.recentEditBootMode.querySelector('option[value="boot-image"]');
      if (editBootOption) editBootOption.disabled = false;
    }
    if (zipImportDraft) {
      ui.zipSourceDisplay.textContent = zipImportDraft.sourceLabel || 'Pending ZIP import';
      ui.zipTargetDisplay.textContent = zipImportDraft.targetDir || 'Pending managed folder';
      ui.zipSummaryDisplay.textContent = zipImportDraft.summary || 'Pending ZIP import review.';
      if (ui.zipLabelInput.value !== (zipImportDraft.displayLabel || '')) {
        ui.zipLabelInput.value = zipImportDraft.displayLabel || '';
      }
      ui.zipIconSelect.value = zipImportDraft.displayIcon || 'APP';
      ui.zipModeSelect.value = zipImportDraft.presetId || 'dos-app';
      if (ui.zipLaunchInput.value !== (zipImportDraft.launchCommand || '')) {
        ui.zipLaunchInput.value = zipImportDraft.launchCommand || '';
      }
      if (ui.zipCandidateSelect) {
        ui.zipCandidateSelect.innerHTML = '<option value="">Custom launch command</option>' + (zipImportDraft.candidates || []).map(function (candidate) {
          return '<option value="' + escapeHtml(candidate) + '">' + escapeHtml(candidate) + '</option>';
        }).join('');
        ui.zipCandidateSelect.value = (zipImportDraft.candidates || []).indexOf(zipImportDraft.launchCommand) !== -1 ? zipImportDraft.launchCommand : '';
      }
    } else {
      ui.zipSourceDisplay.textContent = 'No pending ZIP import.';
      ui.zipTargetDisplay.textContent = 'No pending managed folder.';
      ui.zipSummaryDisplay.textContent = 'ZIP import review happens before extraction so the guessed launch command can be corrected first.';
      if (ui.zipLabelInput.value) ui.zipLabelInput.value = '';
      ui.zipIconSelect.value = 'APP';
      ui.zipModeSelect.value = 'dos-app';
      if (ui.zipLaunchInput.value) ui.zipLaunchInput.value = '';
      if (ui.zipCandidateSelect) {
        ui.zipCandidateSelect.innerHTML = '<option value="">Custom launch command</option>';
        ui.zipCandidateSelect.value = '';
      }
    }
    if (importDraft) {
      ui.importSourceDisplay.textContent = importDraft.sourceLabel || 'Pending import';
      ui.importTargetDisplay.textContent = importDraft.targetDir || 'Pending managed folder';
      ui.importSummaryDisplay.textContent = importDraft.summary || 'Pending import settings.';
      if (ui.importLabelInput.value !== (importDraft.displayLabel || '')) {
        ui.importLabelInput.value = importDraft.displayLabel || '';
      }
      ui.importIconSelect.value = importDraft.displayIcon || inferImportIcon(importDraft.kind, importDraft.imageMeta);
      ui.importModeSelect.value = importDraft.presetId || 'dos-app';
      ui.importMountRow.classList.toggle('hidden', !importDraft.isImage);
      ui.importMountTarget.value = importDraft.mountTarget || 'A';
      ui.importBootRow.classList.toggle('hidden', !importDraft.isImage);
      ui.importBootMode.value = importDraft.bootMode || 'browse';
      if (importDraft.isImage) {
        var bootOption = ui.importBootMode.querySelector('option[value="boot-image"]');
        if (bootOption) bootOption.disabled = !importDraft.imageMeta || !importDraft.imageMeta.bootable;
        if ((!importDraft.imageMeta || !importDraft.imageMeta.bootable) && ui.importBootMode.value === 'boot-image') {
          ui.importBootMode.value = 'browse';
        }
      }
      if (ui.importLaunchInput.value !== (importDraft.launchCommand || '')) {
        ui.importLaunchInput.value = importDraft.launchCommand || '';
      }
    } else {
      ui.importSourceDisplay.textContent = 'No pending import.';
      ui.importTargetDisplay.textContent = 'No pending import.';
      ui.importSummaryDisplay.textContent = 'Import copies files into a managed Main folder first. This step lets you confirm how the imported content should boot inside C:\\APP.';
      if (ui.importLabelInput.value) {
        ui.importLabelInput.value = '';
      }
      ui.importIconSelect.value = 'APP';
      ui.importModeSelect.value = 'dos-app';
      ui.importMountRow.classList.add('hidden');
      ui.importBootRow.classList.add('hidden');
      if (ui.importLaunchInput.value) {
        ui.importLaunchInput.value = '';
      }
      ui.importMountTarget.value = 'A';
      ui.importBootMode.value = 'browse';
      var defaultBootOption = ui.importBootMode.querySelector('option[value="boot-image"]');
      if (defaultBootOption) defaultBootOption.disabled = false;
    }
    ui.runtimeStatus.textContent = runtime ? runtime.state : 'Idle';
    ui.runtimeSource.textContent = state.runtimeSource;
    ui.lastImportDisplay.textContent = state.lastImportSummary || formatTimestamp(state.lastImportAt);
    ui.lastSyncDisplay.textContent = state.lastSyncSummary || formatTimestamp(state.lastSyncAt);
    var restartNeeded = !!lastBootSignature && lastBootSignature !== getCompatibilitySignature();
    ui.menuStatus.textContent = getMachineHint(preset) + ' | ' + (runtime ? runtime.state : 'Idle') + (state.ipxEnabled ? (' | ipx ' + normalizeIpxRoom(state.ipxRoom)) : '') + (restartNeeded ? ' | restart required' : '');
    ui.appBody.classList.toggle('inspector-closed', !state.inspectorOpen);
    ui.appBody.classList.toggle('log-closed', !state.logOpen);
    ui.appBody.classList.toggle('focus-view', !!state.focusView);
    var crtMode = normalizeCrtMode(state.crtMode);
    var shaderActive = state.crtOverlay !== false && crtMode === 'aliens-shader';
    ui.dosStage.classList.toggle('smooth', state.scaleMode === 'smooth');
    ui.dosStage.classList.toggle('crt-disabled', state.crtOverlay === false);
    if (runtime && typeof runtime.setViewportMode === 'function' && runtime.viewportMode !== normalizeViewportMode(state.viewportMode)) {
      runtime.setViewportMode(state.viewportMode);
    }
    if (runtime && typeof runtime.setMouseMode === 'function' && runtime.mouseMode !== normalizeMouseMode(state.mouseMode)) {
      runtime.setMouseMode(state.mouseMode);
    }
    if (runtime && typeof runtime.setGamepadMode === 'function' && runtime.gamepadMode !== normalizeGamepadMode(state.gamepadMode)) {
      runtime.setGamepadMode(state.gamepadMode);
    }
    if (runtime && typeof runtime.setKeyboardPadConfig === 'function') {
      runtime.setKeyboardPadConfig(state.keyboardPadEnabled, state.keyboardPadMap);
    }
    ui.inspectorTitle.textContent = getInspectorTitle(state.inspectorSection);
    if (ui.viewportModeSelect) ui.viewportModeSelect.value = normalizeViewportMode(state.viewportMode);
    if (ui.mouseModeSelect) ui.mouseModeSelect.value = normalizeMouseMode(state.mouseMode);
    if (ui.gamepadModeSelect) ui.gamepadModeSelect.value = normalizeGamepadMode(state.gamepadMode);
    if (ui.crtModeSelect) ui.crtModeSelect.value = crtMode;
    if (ui.keyboardPadEnabledCheckbox) ui.keyboardPadEnabledCheckbox.checked = isKeyboardPadEnabled(state.keyboardPadEnabled);
    if (ui.cpuPresetSelect) ui.cpuPresetSelect.value = state.cpuPreset || 'auto';
    if (ui.cpuCoreSelect) ui.cpuCoreSelect.value = state.cpuCore || 'auto';
    if (ui.xmsCheckbox) ui.xmsCheckbox.checked = state.xms !== false;
    if (ui.emsCheckbox) ui.emsCheckbox.checked = state.ems !== false;
    if (ui.umbCheckbox) ui.umbCheckbox.checked = state.umb !== false;
    if (ui.graphicsMachineSelect) ui.graphicsMachineSelect.value = state.graphicsMachine || 'svga_s3';
    if (ui.renderOutputSelect) ui.renderOutputSelect.value = state.renderOutput || 'surface';
    if (ui.renderScalerSelect) ui.renderScalerSelect.value = state.renderScaler || 'none';
    if (ui.frameskipSelect) ui.frameskipSelect.value = String(Number(state.frameskip || 0));
    if (ui.aspectCorrectionCheckbox) ui.aspectCorrectionCheckbox.checked = state.aspectCorrection === true;
    if (ui.audioEnabledCheckbox) ui.audioEnabledCheckbox.checked = state.audioEnabled !== false;
    if (ui.sbTypeSelect) ui.sbTypeSelect.value = state.sbType || 'sb16';
    if (ui.gusCheckbox) ui.gusCheckbox.checked = state.gus === true;
    if (ui.pcSpeakerCheckbox) ui.pcSpeakerCheckbox.checked = state.pcSpeaker !== false;
    if (ui.mpu401Select) ui.mpu401Select.value = state.mpu401 || 'intelligent';
    if (ui.ipxEnabledCheckbox) ui.ipxEnabledCheckbox.checked = state.ipxEnabled === true;
    if (ui.ipxBackendHostInput) ui.ipxBackendHostInput.value = normalizeIpxBackendHost(state.ipxBackendHost);
    if (ui.ipxRoomInput) ui.ipxRoomInput.value = normalizeIpxRoom(state.ipxRoom);

    document.querySelectorAll('.inspector-section').forEach(function (sectionEl) {
      sectionEl.classList.toggle('active', sectionEl.getAttribute('data-section') === state.inspectorSection);
    });
    document.querySelectorAll('[data-scale]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-scale') === state.scaleMode);
    });
    document.querySelectorAll('[data-viewport-mode]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-viewport-mode') === normalizeViewportMode(state.viewportMode));
    });
    document.querySelectorAll('[data-mouse-mode]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-mouse-mode') === normalizeMouseMode(state.mouseMode));
    });
    document.querySelectorAll('[data-gamepad-mode]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-gamepad-mode') === normalizeGamepadMode(state.gamepadMode));
    });
    document.querySelectorAll('[data-action="toggle-keyboard-pad"]').forEach(function (node) {
      node.classList.toggle('checked', isKeyboardPadEnabled(state.keyboardPadEnabled));
    });
    document.querySelectorAll('[data-preset]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-preset') === state.presetId);
    });
    document.querySelectorAll('[data-cpu-preset]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-cpu-preset') === (state.cpuPreset || 'auto'));
    });
    document.querySelectorAll('[data-cpu-core]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-cpu-core') === (state.cpuCore || 'auto'));
    });
    document.querySelectorAll('[data-memory-flag]').forEach(function (node) {
      var flagName = node.getAttribute('data-memory-flag');
      node.classList.toggle('checked', state[flagName] !== false);
    });
    document.querySelectorAll('[data-action="toggle-crt-overlay"]').forEach(function (node) {
      node.classList.toggle('checked', state.crtOverlay !== false);
    });
    document.querySelectorAll('[data-crt-mode]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-crt-mode') === crtMode);
    });
    document.querySelectorAll('[data-graphics-machine]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-graphics-machine') === (state.graphicsMachine || 'svga_s3'));
    });
    document.querySelectorAll('[data-render-output]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-render-output') === (state.renderOutput || 'surface'));
    });
    document.querySelectorAll('[data-render-scaler]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-render-scaler') === (state.renderScaler || 'none'));
    });
    document.querySelectorAll('[data-frameskip]').forEach(function (node) {
      node.classList.toggle('checked', Number(node.getAttribute('data-frameskip')) === Number(state.frameskip || 0));
    });
    document.querySelectorAll('[data-action="toggle-aspect-correction"]').forEach(function (node) {
      node.classList.toggle('checked', state.aspectCorrection === true);
    });
    document.querySelectorAll('[data-action="toggle-audio-enabled"]').forEach(function (node) {
      node.classList.toggle('checked', state.audioEnabled !== false);
    });
    document.querySelectorAll('[data-audio-flag]').forEach(function (node) {
      var flagName = node.getAttribute('data-audio-flag');
      node.classList.toggle('checked', state[flagName] === true || (flagName === 'pcSpeaker' && state.pcSpeaker !== false));
    });
    document.querySelectorAll('[data-sb-type]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-sb-type') === (state.sbType || 'sb16'));
    });
    document.querySelectorAll('[data-mpu401]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-mpu401') === (state.mpu401 || 'intelligent'));
    });
    document.querySelectorAll('[data-action="toggle-ipx-enabled"]').forEach(function (node) {
      node.classList.toggle('checked', state.ipxEnabled === true);
    });
    document.querySelectorAll('[data-action="toggle-inspector"]').forEach(function (node) {
      node.classList.toggle('checked', !!state.inspectorOpen);
    });
    document.querySelectorAll('[data-action="toggle-log"]').forEach(function (node) {
      node.classList.toggle('checked', !!state.logOpen);
    });
    document.querySelectorAll('[data-action="focus-view"]').forEach(function (node) {
      node.classList.toggle('checked', !!state.focusView);
    });
    if (ui.keyboardPadCaptureHint) {
      ui.keyboardPadCaptureHint.textContent = getKeyboardPadCaptureMessage();
      ui.keyboardPadCaptureHint.classList.toggle('capture-active', !!pendingKeyboardPadBind);
    }
    if (ui.keyboardPadBindButtons) {
      KEYBOARD_PAD_CONTROLS.forEach(function (control) {
        var button = ui.keyboardPadBindButtons[control.id];
        if (!button) return;
        button.textContent = formatKeyboardPadBinding((state.keyboardPadMap || {})[control.id]);
        button.classList.toggle('capture-active', pendingKeyboardPadBind === control.id);
      });
    }
    ui.pixelatedBtn.classList.toggle('toggle-active', state.scaleMode === 'pixelated');
    ui.smoothBtn.classList.toggle('toggle-active', state.scaleMode === 'smooth');
    if (ui.crtOverlayBtn) ui.crtOverlayBtn.classList.toggle('toggle-active', state.crtOverlay !== false);
    if (shaderDisplay && typeof shaderDisplay.setEnabled === 'function') {
      shaderDisplay.setEnabled(shaderActive);
    }
    if (ui.applyImportBtn) ui.applyImportBtn.disabled = busy || !importDraft;
    if (ui.applyImportRestartBtn) ui.applyImportRestartBtn.disabled = busy || !importDraft;
    if (ui.applyRecentEditBtn) ui.applyRecentEditBtn.disabled = busy || !recentEditDraft;
    if (ui.applyRecentEditRestartBtn) ui.applyRecentEditRestartBtn.disabled = busy || !recentEditDraft;
    if (ui.duplicateRecentEditBtn) ui.duplicateRecentEditBtn.disabled = busy || !recentEditDraft;
    if (ui.deleteRecentEditBtn) ui.deleteRecentEditBtn.disabled = busy || !recentEditDraft;
    if (ui.exportRecentEditBtn) ui.exportRecentEditBtn.disabled = busy || !recentEditDraft;
    if (ui.importRecentProfileBtn) ui.importRecentProfileBtn.disabled = busy;
    if (ui.recentEditLabelInput) ui.recentEditLabelInput.disabled = busy || !recentEditDraft;
    if (ui.recentEditIconSelect) ui.recentEditIconSelect.disabled = busy || !recentEditDraft;
    if (ui.recentEditTagsInput) ui.recentEditTagsInput.disabled = busy || !recentEditDraft;
    if (ui.recentEditNotesInput) ui.recentEditNotesInput.disabled = busy || !recentEditDraft;
    if (ui.recentEditModeSelect) ui.recentEditModeSelect.disabled = busy || !recentEditDraft;
    if (ui.recentEditMountTarget) ui.recentEditMountTarget.disabled = busy || !recentEditDraft || recentEditDraft.kind !== 'image';
    if (ui.recentEditBootMode) ui.recentEditBootMode.disabled = busy || !recentEditDraft || recentEditDraft.kind !== 'image';
    if (ui.recentEditLaunchInput) ui.recentEditLaunchInput.disabled = busy || !recentEditDraft;
    if (ui.applyZipImportBtn) ui.applyZipImportBtn.disabled = busy || !zipImportDraft;
    if (ui.applyZipImportRestartBtn) ui.applyZipImportRestartBtn.disabled = busy || !zipImportDraft;
    if (ui.clearZipImportBtn) ui.clearZipImportBtn.disabled = busy || !zipImportDraft;
    if (ui.zipLabelInput) ui.zipLabelInput.disabled = busy || !zipImportDraft;
    if (ui.zipIconSelect) ui.zipIconSelect.disabled = busy || !zipImportDraft;
    if (ui.zipModeSelect) ui.zipModeSelect.disabled = busy || !zipImportDraft;
    if (ui.zipCandidateSelect) ui.zipCandidateSelect.disabled = busy || !zipImportDraft || !(zipImportDraft.candidates || []).length;
    if (ui.zipLaunchInput) ui.zipLaunchInput.disabled = busy || !zipImportDraft;
    if (ui.importModeSelect) ui.importModeSelect.disabled = busy || !importDraft;
    if (ui.importLabelInput) ui.importLabelInput.disabled = busy || !importDraft;
    if (ui.importIconSelect) ui.importIconSelect.disabled = busy || !importDraft;
    if (ui.importMountTarget) ui.importMountTarget.disabled = busy || !importDraft || !importDraft.isImage;
    if (ui.importBootMode) ui.importBootMode.disabled = busy || !importDraft || !importDraft.isImage;
    if (ui.importLaunchInput) ui.importLaunchInput.disabled = busy || !importDraft;
    if (ui.ipxEnabledCheckbox) ui.ipxEnabledCheckbox.disabled = busy;
    if (ui.ipxBackendHostInput) ui.ipxBackendHostInput.disabled = busy;
    if (ui.ipxRoomInput) ui.ipxRoomInput.disabled = busy;
    if (ui.keyboardPadEnabledCheckbox) ui.keyboardPadEnabledCheckbox.disabled = busy;
    if (ui.keyboardPadBindButtons) {
      KEYBOARD_PAD_CONTROLS.forEach(function (control) {
        if (ui.keyboardPadBindButtons[control.id]) ui.keyboardPadBindButtons[control.id].disabled = busy;
        if (ui.keyboardPadClearButtons[control.id]) ui.keyboardPadClearButtons[control.id].disabled = busy;
      });
    }
    if (ui.recentProgramsList) {
      if (!recentPrograms.length) {
        ui.recentProgramsList.innerHTML = '<div class="recent-program-empty">No managed imports yet.</div>';
      } else {
        ui.recentProgramsList.innerHTML = recentPrograms.map(function (entry) {
          var label = escapeHtml(entry.displayLabel || entry.sourceLabel || basename(entry.targetDir) || 'Imported Program');
          var badge = escapeHtml(entry.displayIcon || inferImportIcon(entry.kind, entry.imageMeta));
          var launchPreview = entry.launchCommand ? escapeHtml(entry.launchCommand).replace(/\n/g, '<br>') : '';
          var meta = [
            escapeHtml(entry.kind === 'image' ? 'Disk/Image Import' : 'ZIP Import'),
            'Source: ' + escapeHtml(entry.sourceLabel || basename(entry.targetDir) || 'Imported Program'),
            entry.kind === 'image' ? ('Mount: ' + escapeHtml((entry.mountTarget || 'A') + ':') + ' | Startup: ' + escapeHtml(String(entry.bootMode || 'browse').replace(/-/g, ' '))) : 'Mount: C:\\APP',
            entry.tags && entry.tags.length ? ('Tags: ' + escapeHtml(entry.tags.join(', '))) : 'Tags: none',
            entry.notes ? ('Notes: ' + escapeHtml(entry.notes).replace(/\n/g, '<br>')) : 'Notes: none',
            escapeHtml(entry.targetDir),
            entry.launchCommand ? ('Launch: <code>' + launchPreview + '</code>') : 'No launch script saved.'
          ];
          return '' +
            '<div class="recent-program-item" data-recent-id="' + escapeHtml(entry.profileId) + '">' +
              '<div class="recent-program-title">' +
                '<span class="recent-program-name-group"><span class="recent-program-badge">' + badge + '</span><span class="recent-program-name">' + label + '</span></span>' +
                '<span class="recent-program-meta">Used ' + escapeHtml(formatTimestamp(entry.lastUsedAt)) + '</span>' +
              '</div>' +
              '<div class="recent-program-meta">' + meta.join('<br>') + '</div>' +
              '<div class="recent-program-actions">' +
                '<button class="retro-btn tiny inspector-action" type="button" data-recent-action="use" data-recent-id="' + escapeHtml(entry.profileId) + '">Use</button>' +
                '<button class="retro-btn tiny inspector-action" type="button" data-recent-action="use-restart" data-recent-id="' + escapeHtml(entry.profileId) + '">Use And Restart</button>' +
                '<button class="retro-btn tiny inspector-action" type="button" data-recent-action="edit" data-recent-id="' + escapeHtml(entry.profileId) + '">Edit</button>' +
                '<button class="retro-btn tiny inspector-action" type="button" data-recent-action="duplicate" data-recent-id="' + escapeHtml(entry.profileId) + '">Duplicate</button>' +
                '<button class="retro-btn tiny inspector-action" type="button" data-recent-action="delete-disk" data-recent-id="' + escapeHtml(entry.profileId) + '">Delete From Disk</button>' +
                '<button class="retro-btn tiny inspector-action" type="button" data-recent-action="forget" data-recent-id="' + escapeHtml(entry.profileId) + '">Forget</button>' +
              '</div>' +
            '</div>';
        }).join('');
      }
    }
    if (ui.recentImportsMenu) {
      if (!recentPrograms.length) {
        ui.recentImportsMenu.innerHTML = '<div class="menu-dynamic-empty">No recent managed imports</div>';
      } else {
        ui.recentImportsMenu.innerHTML = '<div class="menu-dynamic-label">Recent Managed Imports</div>' + recentPrograms.slice(0, 5).map(function (entry) {
          var label = escapeHtml(entry.displayLabel || entry.sourceLabel || basename(entry.targetDir) || 'Imported Program');
          var badge = escapeHtml(entry.displayIcon || inferImportIcon(entry.kind, entry.imageMeta));
          var meta = escapeHtml(entry.kind === 'image' ? ('Disk/Image Import | ' + (entry.mountTarget || 'A') + ': | ' + String(entry.bootMode || 'browse').replace(/-/g, ' ')) : 'ZIP Import');
          var checked = ((state.activeRecentProfileId && state.activeRecentProfileId === entry.profileId) || (!state.activeRecentProfileId && state.programDir === entry.targetDir)) ? ' checked' : '';
          return '' +
            '<button class="menu-action' + checked + '" type="button" data-action="use-recent-program" data-recent-id="' + escapeHtml(entry.profileId) + '">' +
              '<span class="menu-recent-row"><span class="recent-program-badge">' + badge + '</span><span class="menu-recent-copy"><span class="menu-recent-name">' + label + '</span><span class="menu-recent-meta">' + meta + '</span></span></span>' +
            '</button>' +
            '<button class="menu-action menu-subaction" type="button" data-action="use-recent-program-restart" data-recent-id="' + escapeHtml(entry.profileId) + '">Use And Restart</button>' +
            '<button class="menu-action menu-subaction" type="button" data-action="edit-recent-program" data-recent-id="' + escapeHtml(entry.profileId) + '">Edit...</button>';
        }).join('');
        bindMenuActionButtons(ui.recentImportsMenu, function () {});
      }
    }
    updateWindowTitle();
  }

  function saveState() {
    state.recentPrograms = normalizeRecentPrograms(state.recentPrograms);
    state.keyboardPadEnabled = state.keyboardPadEnabled === true;
    state.keyboardPadMap = normalizeKeyboardPadMap(state.keyboardPadMap);
      return root.DosMachineConfigStore.save(state).then(function (saved) {
      state = saved;
      updateUi();
    });
  }

  function saveLaunchCommand() {
    state.launchCommand = normalizeLaunchCommand(ui.launchCommandInput.value);
    appendLog('', state.launchCommand ? 'Launch script saved.' : 'Launch script cleared.');
    return saveState();
  }

  function setInspector(section, open) {
    state.inspectorSection = section || state.inspectorSection;
    state.inspectorOpen = open !== false;
    if (state.inspectorOpen) {
      state.focusView = false;
    }
    if (!state.inspectorOpen || state.inspectorSection !== 'display') {
      pendingKeyboardPadBind = '';
    }
    return saveState();
  }

  function setScaleMode(mode) {
    state.scaleMode = mode === 'smooth' ? 'smooth' : 'pixelated';
    appendLog('', 'Display scaling changed to ' + state.scaleMode + '.');
    return saveState();
  }

  function setViewportMode(mode) {
    state.viewportMode = normalizeViewportMode(mode);
    if (runtime && typeof runtime.setViewportMode === 'function') {
      runtime.setViewportMode(state.viewportMode);
    }
    appendLog('', 'Viewport mode changed to ' + state.viewportMode + '.');
    return saveState();
  }

  function setMouseMode(mode) {
    state.mouseMode = normalizeMouseMode(mode);
    if (runtime && typeof runtime.setMouseMode === 'function') {
      runtime.setMouseMode(state.mouseMode);
    }
    appendLog('', 'Mouse mode changed to ' + state.mouseMode + '.');
    return saveState();
  }

  function setGamepadMode(mode) {
    state.gamepadMode = normalizeGamepadMode(mode);
    if (runtime && typeof runtime.setGamepadMode === 'function') {
      runtime.setGamepadMode(state.gamepadMode);
    }
    appendLog('', 'Gamepad mode changed to ' + state.gamepadMode + '.');
    return saveState();
  }

  function setKeyboardPadEnabled(enabled) {
    state.keyboardPadEnabled = enabled === true;
    if (runtime && typeof runtime.setKeyboardPadConfig === 'function') {
      runtime.setKeyboardPadConfig(state.keyboardPadEnabled, state.keyboardPadMap);
    }
    appendLog('', 'Keyboard pad ' + (state.keyboardPadEnabled ? 'enabled.' : 'disabled.'));
    return saveState();
  }

  function beginKeyboardPadCapture(controlId) {
    if (!getKeyboardPadControlMeta(controlId)) return;
    pendingKeyboardPadBind = controlId;
    state.inspectorSection = 'display';
    state.inspectorOpen = true;
    updateUi();
  }

  function clearKeyboardPadBinding(controlId) {
    if (!getKeyboardPadControlMeta(controlId)) return Promise.resolve();
    assignKeyboardPadBinding(controlId, '');
    if (runtime && typeof runtime.setKeyboardPadConfig === 'function') {
      runtime.setKeyboardPadConfig(state.keyboardPadEnabled, state.keyboardPadMap);
    }
    appendLog('', getKeyboardPadControlMeta(controlId).label + ' binding cleared.');
    pendingKeyboardPadBind = '';
    return saveState();
  }

  function handleKeyboardPadCapture(event) {
    var control;
    if (!pendingKeyboardPadBind) return;
    control = getKeyboardPadControlMeta(pendingKeyboardPadBind);
    if (!control) {
      pendingKeyboardPadBind = '';
      updateUi();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === 'function') {
      event.stopImmediatePropagation();
    }
    if (event.code === 'Escape') {
      pendingKeyboardPadBind = '';
      updateUi();
      return;
    }
    if (event.code === 'Backspace' || event.code === 'Delete') {
      clearKeyboardPadBinding(control.id);
      return;
    }
    assignKeyboardPadBinding(control.id, event.code);
    if (runtime && typeof runtime.setKeyboardPadConfig === 'function') {
      runtime.setKeyboardPadConfig(state.keyboardPadEnabled, state.keyboardPadMap);
    }
    appendLog('', control.label + ' bound to ' + formatKeyboardPadBinding(event.code) + '.');
    pendingKeyboardPadBind = '';
    saveState();
  }

  function toggleCrtOverlay() {
    state.crtOverlay = state.crtOverlay === false;
    appendLog('', 'CRT overlay ' + (state.crtOverlay !== false ? 'enabled.' : 'disabled.'));
    return saveState();
  }

  function setCrtMode(mode) {
    state.crtMode = normalizeCrtMode(mode);
    if (state.crtMode === 'aliens-shader') state.crtOverlay = true;
    appendLog('', 'CRT style changed to ' + (state.crtMode === 'aliens-shader' ? 'Aliens Shader.' : 'Overlay.'));
    return saveState();
  }

  function setCpuPreset(preset) {
    state.cpuPreset = preset || 'auto';
    appendLog('', 'CPU preset changed to ' + state.cpuPreset + '. Restart to apply.');
    return saveState();
  }

  function setCpuCore(core) {
    state.cpuCore = core || 'auto';
    appendLog('', 'CPU core changed to ' + state.cpuCore + '. Restart to apply.');
    return saveState();
  }

  function setAudioEnabled(enabled) {
    state.audioEnabled = enabled !== false;
    appendLog('', 'Audio output changed to ' + (state.audioEnabled ? 'enabled' : 'disabled') + '. Restart to apply.');
    return saveState();
  }

  function setSbType(sbType) {
    state.sbType = /^(none|sb1|sb2|sbpro1|sbpro2|sb16)$/i.test(String(sbType || '')) ? String(sbType).toLowerCase() : 'sb16';
    appendLog('', 'Sound Blaster changed to ' + state.sbType + '. Restart to apply.');
    return saveState();
  }

  function setMpu401(mode) {
    state.mpu401 = /^(none|uart|intelligent)$/i.test(String(mode || '')) ? String(mode).toLowerCase() : 'intelligent';
    appendLog('', 'MPU-401 changed to ' + state.mpu401 + '. Restart to apply.');
    return saveState();
  }

  function setGraphicsMachine(machineType) {
    state.graphicsMachine = /^(svga_s3|vesa_nolfb|vgaonly|ega|cga|tandy|hercules)$/i.test(String(machineType || '')) ? String(machineType).toLowerCase() : 'svga_s3';
    appendLog('', 'Graphics machine changed to ' + state.graphicsMachine + '. Restart to apply.');
    return saveState();
  }

  function setRenderOutput(output) {
    state.renderOutput = /^(surface|overlay|opengl|openglnb|ddraw)$/i.test(String(output || '')) ? String(output).toLowerCase() : 'surface';
    appendLog('', 'DOSBox output changed to ' + state.renderOutput + '. Restart to apply.');
    return saveState();
  }

  function setRenderScaler(scaler) {
    state.renderScaler = /^(none|normal2x|normal3x|advmame2x|advmame3x|hq2x|hq3x|tv2x|scan2x)$/i.test(String(scaler || '')) ? String(scaler).toLowerCase() : 'none';
    appendLog('', 'DOSBox scaler changed to ' + state.renderScaler + '. Restart to apply.');
    return saveState();
  }

  function setFrameskip(value) {
    state.frameskip = Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
    appendLog('', 'Frameskip changed to ' + state.frameskip + '. Restart to apply.');
    return saveState();
  }

  function setAspectCorrection(enabled) {
    state.aspectCorrection = enabled === true;
    appendLog('', 'Aspect correction ' + (state.aspectCorrection ? 'enabled' : 'disabled') + '. Restart to apply.');
    return saveState();
  }

  function toggleMemoryFlag(flagName) {
    state[flagName] = !state[flagName];
    appendLog('', flagName.toUpperCase() + ' changed to ' + (state[flagName] ? 'enabled' : 'disabled') + '. Restart to apply.');
    return saveState();
  }

  function toggleAudioFlag(flagName) {
    state[flagName] = !state[flagName];
    appendLog('', flagName === 'pcSpeaker'
      ? ('PC speaker changed to ' + (state[flagName] ? 'enabled' : 'disabled') + '. Restart to apply.')
      : ('Gravis Ultrasound changed to ' + (state[flagName] ? 'enabled' : 'disabled') + '. Restart to apply.'));
    return saveState();
  }

  function resetCompatibilityDefaults() {
    state.viewportMode = 'native';
    state.mouseMode = 'desktop';
    state.gamepadMode = 'off';
    state.keyboardPadEnabled = false;
    state.keyboardPadMap = cloneDefaultKeyboardPadMap();
    state.cpuPreset = 'auto';
    state.cpuCore = 'auto';
    state.xms = true;
    state.ems = true;
    state.umb = true;
    state.audioEnabled = true;
    state.sbType = 'sb16';
    state.gus = false;
    state.pcSpeaker = true;
    state.mpu401 = 'intelligent';
    state.graphicsMachine = 'svga_s3';
    state.renderOutput = 'surface';
    state.renderScaler = 'none';
    state.frameskip = 0;
    state.aspectCorrection = false;
    state.ipxEnabled = false;
    state.ipxBackendHost = 'wss://netherlands.dos.zone';
    state.ipxRoom = 'vellum';
    state.crtMode = 'overlay';
    if (runtime && typeof runtime.setViewportMode === 'function') {
      runtime.setViewportMode(state.viewportMode);
    }
    if (runtime && typeof runtime.setGamepadMode === 'function') {
      runtime.setGamepadMode(state.gamepadMode);
    }
    if (runtime && typeof runtime.setKeyboardPadConfig === 'function') {
      runtime.setKeyboardPadConfig(state.keyboardPadEnabled, state.keyboardPadMap);
    }
    appendLog('', 'Compatibility settings reset to defaults. Restart to apply.');
    return saveState();
  }

  function setIpxEnabled(enabled) {
    state.ipxEnabled = enabled === true;
    appendLog('', 'Experimental IPX changed to ' + (state.ipxEnabled ? 'enabled' : 'disabled') + '. Restart to apply.');
    return saveState();
  }

  function setIpxBackendHost(value) {
    state.ipxBackendHost = normalizeIpxBackendHost(value);
    state.ipxBackendName = deriveIpxBackendName(state.ipxBackendHost);
    appendLog('', 'IPX relay server changed to ' + state.ipxBackendHost + '. Restart to apply.');
    return saveState();
  }

  function setIpxRoom(value) {
    state.ipxRoom = normalizeIpxRoom(value);
    appendLog('', 'IPX session code changed to ' + state.ipxRoom + '. Restart to apply.');
    return saveState();
  }

  function setPreset(presetId) {
    state.presetId = presetId;
    appendLog('', 'Preset changed to ' + root.DosMachinePresets.get(state.presetId).label + '.');
    return saveState();
  }

  function toggleFocusView() {
    state.focusView = !state.focusView;
    if (state.focusView) {
      pendingKeyboardPadBind = '';
    }
    appendLog('', state.focusView ? 'Full DOS view enabled.' : 'Full DOS view disabled.');
    return saveState();
  }

  function focusDosInput() {
    if (runtime && typeof runtime.focus === 'function') {
      runtime.focus();
      appendLog('', 'DOS input focused.');
    } else {
      appendLog('warn', 'DOS input focus is not available yet.');
    }
  }

  function showKeyboardTips() {
    setInspector('keyboard', true);
    appendLog('', 'Tip: click inside the DOS surface or use View -> Focus DOS Input if keyboard focus is lost. Keyboard Pad bindings are configured in Display & Mode.');
  }

  function toggleLogOpen() {
    state.logOpen = !state.logOpen;
    return saveState();
  }

  function ensureSharedStorageDirectory() {
    var sharedRef = normalizeStorageRef(state.sharedDirRef, state.sharedDir);
    if (!sharedRef) return Promise.reject(new Error('No shared storage folder selected.'));
    return root.DosMachineHost.storageFs.mkdir(sharedRef).catch(function () {
      return root.DosMachineHost.storageFs.mkdir(sharedRef);
    });
  }

  function buildBootPayload() {
    var preset = root.DosMachinePresets.get(state.presetId);
    var sharedRef = normalizeStorageRef(state.sharedDirRef, state.sharedDir);
    var programRef = normalizeStorageRef(state.programDirRef, state.programDir);
    var sharedPromise = ensureSharedStorageDirectory().then(function () {
      return root.DosMachineFsSync.buildInitFsFromStorage(sharedRef, {
        targetRoot: 'SHARED',
        summaryLabel: describeStorageSelection(state.sharedDir, sharedRef),
        streamLargeFiles: true
      });
    });
    var programPromise = state.programDir && programRef
      ? root.DosMachineFsSync.buildInitFsFromStorage(programRef, {
          targetRoot: 'APP',
          summaryLabel: describeStorageSelection(state.programDir, programRef),
          streamLargeFiles: true
        })
      : Promise.resolve({
          initFs: [],
          initDirs: [],
          deferredFs: [],
          summary: 'No DOS program folder imported.',
          fileCount: 0,
          totalBytes: 0
        });

    return Promise.all([sharedPromise, programPromise]).then(function (results) {
      var sharedPayload = results[0];
      var programPayload = results[1];
      var deferredFs = programPayload.deferredFs.concat(sharedPayload.deferredFs);
      var initDirs = (programPayload.initDirs || []).concat(sharedPayload.initDirs || []);
      var seenDirs = Object.create(null);
      initDirs = initDirs.filter(function (dirPath) {
        var key = String(dirPath || '');
        if (!key || seenDirs[key]) return false;
        seenDirs[key] = true;
        return true;
      });
      var bootFiles = root.DosMachineConf.buildBootFiles(state, preset, {
        waitForStagedImport: deferredFs.length > 0
      });
      var importSummary = [];
      if (programPayload.fileCount) importSummary.push(programPayload.summary);
      importSummary.push(sharedPayload.summary);
      return {
        preset: preset,
        initDirs: initDirs,
        initFs: bootFiles.concat(programPayload.initFs, sharedPayload.initFs),
        deferredFs: deferredFs,
        dosboxConf: root.DosMachineConf.buildDosboxConf(state, preset),
        importSummary: importSummary.join(' | '),
        ipxEnabled: state.ipxEnabled === true,
        ipxBackendName: deriveIpxBackendName(state.ipxBackendHost),
        ipxBackendHost: normalizeIpxBackendHost(state.ipxBackendHost),
        ipxRoom: normalizeIpxRoom(state.ipxRoom)
      };
    });
  }

  function streamDeferredImport(entry) {
    var ci = runtime && runtime.ci;
    var module = ci && ci.transport && ci.transport.module;
    var fs = module && module.FS;
    var baseDir = '/home/web_user';
    if (!ci || !module || !fs || typeof fs.writeFile !== 'function' || typeof fs.createPath !== 'function') {
      return Promise.reject(new Error('js-dos direct FS access is unavailable for staged import.'));
    }
    function normalizeDosPath(path) {
      var text = String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
      return text;
    }
    function ensureParentDir(path) {
      var clean = normalizeDosPath(path);
      var parts = clean.split('/');
      var dir = baseDir;
      var index;
      if (parts.length <= 1) return;
      for (index = 0; index < parts.length - 1; index += 1) {
        if (!parts[index]) continue;
        fs.createPath(dir, parts[index], true, true);
        dir += '/' + parts[index];
      }
    }
    function writeBytes(path, bytes) {
      var clean = normalizeDosPath(path);
      ensureParentDir(clean);
      fs.writeFile(baseDir + '/' + clean, bytes);
    }
    function writeStream(path, stream) {
      var clean = normalizeDosPath(path);
      var target = baseDir + '/' + clean;
      var reader = stream.getReader();
      var file = null;
      var position = 0;
      ensureParentDir(clean);
      try {
        file = fs.open(target, 'w+');
      } catch (err) {
        return Promise.reject(err);
      }
      return reader.read().then(function pump(result) {
        if (result.done) {
          try {
            fs.close(file);
          } catch (closeErr) {}
          return null;
        }
        if (result.value && result.value.length) {
          fs.write(file, result.value, 0, result.value.length, position);
          position += result.value.length;
        }
        return reader.read().then(pump);
      }).catch(function (err) {
        try {
          fs.close(file);
        } catch (closeErr) {}
        throw err;
      });
    }
    appendLog('', 'Streaming ' + entry.path + ' (' + formatBytes(entry.size) + ') into DOS.');
    return root.fetch(entry.sourceUrl, {
      credentials: 'same-origin'
    }).then(function (response) {
      if (!response || !response.ok) {
        throw new Error('Could not stream ' + entry.path + ' from Home (' + ((response && response.status) || 'network error') + ').');
      }
      if (response.body) {
        return writeStream(entry.path, response.body);
      }
      return response.arrayBuffer().then(function (buffer) {
        writeBytes(entry.path, new Uint8Array(buffer));
      });
    }).then(function () {
      appendLog('', 'Staged ' + entry.path + '.');
    });
  }

  function stageDeferredImports(entries) {
    var ci = runtime && runtime.ci;
    var markerBytes = new TextEncoder().encode('ready\r\n');
    var module = ci && ci.transport && ci.transport.module;
    var fs = module && module.FS;
    var baseDir = '/home/web_user';
    var totalBytes = 0;
    var chain = Promise.resolve();
    var list = Array.isArray(entries) ? entries.slice() : [];

    if (!list.length) {
      return Promise.resolve({
        fileCount: 0,
        totalBytes: 0
      });
    }
    if (!ci || !module || !fs || typeof fs.writeFile !== 'function') {
      return Promise.reject(new Error('js-dos cannot stage large Home files after boot.'));
    }

    appendLog('', 'Staging ' + list.length + ' large file(s) into DOS after boot.');
    list.forEach(function (entry) {
      totalBytes += Number(entry && entry.size || 0) || 0;
      chain = chain.then(function () {
        return streamDeferredImport(entry);
      });
    });

    return chain.then(function () {
      fs.writeFile(baseDir + '/' + String(DOS_READY_MARKER || '').replace(/^\/+/, ''), markerBytes);
      return null;
    }).then(function () {
      appendLog('', 'Deferred DOS import complete (' + list.length + ' file(s), ' + formatBytes(totalBytes) + ').');
      return {
        fileCount: list.length,
        totalBytes: totalBytes
      };
    });
  }

  function startMachine(reason) {
    setBusy(true);
    appendLog('', 'Preparing DOS machine (' + reason + ').');
    return buildBootPayload().then(function (payload) {
      ui.runtimeStatus.textContent = 'Booting';
      if (payload.ipxEnabled) {
        appendLog('', 'Experimental IPX enabled: relay ' + payload.ipxBackendHost + ' | session ' + payload.ipxRoom + '.');
      }
      return runtime.start({
        dosboxConf: payload.dosboxConf,
        initDirs: payload.initDirs,
        initFs: payload.initFs,
        workerThread: !(payload.deferredFs && payload.deferredFs.length),
        ipxEnabled: payload.ipxEnabled,
        ipxBackendName: payload.ipxBackendName,
        ipxBackendHost: payload.ipxBackendHost,
        ipxRoom: payload.ipxRoom,
        keyboardPadEnabled: state.keyboardPadEnabled === true,
        keyboardPadMap: normalizeKeyboardPadMap(state.keyboardPadMap),
        onEvent: function (event) {
          appendLog('', 'js-dos event: ' + event);
          if (event === 'ci-ready') {
            appendLog('', 'js-dos command interface is ready.');
          }
        }
      }).then(function () {
        if (payload.deferredFs && payload.deferredFs.length) {
          ui.runtimeStatus.textContent = 'Importing Files';
          return stageDeferredImports(payload.deferredFs).then(function () {
            return payload;
          });
        }
        return payload;
      }).then(function () {
        state.lastImportAt = Date.now();
        state.lastImportSummary = payload.importSummary;
        lastBootSignature = getCompatibilitySignature();
        appendLog('', payload.importSummary);
        appendLog('', 'Machine booted in ' + payload.preset.label + '.');
        return saveState();
      });
    }).catch(function (err) {
      return runtime.stop().catch(function () {}).then(function () {
        appendLog('error', err.message || 'Boot failed.');
        root.DosMachineHost.notify(APP_TITLE, err.message || 'Boot failed.', 'error');
        throw err;
      });
    }).finally(function () {
      setBusy(false);
      updateUi();
    });
  }

  function syncNow() {
    if (!runtime || !runtime.ci) {
      appendLog('warn', 'Sync skipped because the emulator is not running.');
      return Promise.resolve();
    }
    setBusy(true);
    ui.runtimeStatus.textContent = 'Syncing';
    appendLog('', 'Syncing C:\\SHARED back to ' + describeStorageSelection(state.sharedDir, state.sharedDirRef) + '.');
    return ensureSharedStorageDirectory().then(function () {
      return root.DosMachineFsSync.syncDosSharedToStorage(runtime.ci, normalizeStorageRef(state.sharedDirRef, state.sharedDir));
    }).then(function (result) {
      state.lastSyncAt = Date.now();
      state.lastSyncSummary = result.summary;
      appendLog('', result.summary);
      return saveState();
    }).catch(function (err) {
      appendLog('error', err.message || 'Sync failed.');
      throw err;
    }).finally(function () {
      setBusy(false);
      updateUi();
    });
  }

  function chooseSharedFolder() {
    return root.DosMachineHost.fileDialog.pickStorageDirectory({
      recentApp: 'dos-machine',
      title: 'Choose Shared DOS Folder',
      message: 'Choose a Main or Remote folder to mirror into C:\\SHARED.',
      kindLabel: 'DOS Shared Folder',
      allowHome: true,
      allowServer: true
    }).then(function (result) {
      if (!result || !result.selected) return;
      var picked = createStorageSelectionFromPicker(result);
      if (!picked) return;
      setSharedStorageSelection(picked.selection, picked.ref);
      appendLog('', 'Shared storage folder changed to ' + describeStorageSelection(state.sharedDir, state.sharedDirRef) + '. Restart or Refresh Shared to apply it.');
      state.inspectorSection = 'storage';
      state.inspectorOpen = true;
      return saveState();
    }).catch(function (err) {
      appendLog('error', err.message || 'Folder selection failed.');
    });
  }

  function chooseProgramFolder() {
    return root.DosMachineHost.fileDialog.pickStorageDirectory({
      recentApp: 'dos-machine',
      title: 'Choose DOS Program Folder',
      message: 'Choose a Main or Remote folder to import into C:\\APP on boot.',
      kindLabel: 'DOS Program Folder',
      allowHome: true,
      allowServer: true
    }).then(function (result) {
      if (!result || !result.selected) return;
      var picked = createStorageSelectionFromPicker(result);
      if (!picked) return;
      importDraft = null;
      zipImportDraft = null;
      recentEditDraft = null;
      setProgramStorageSelection(picked.selection, picked.ref);
      state.activeRecentProfileId = '';
      state.inspectorSection = 'program';
      state.inspectorOpen = true;
      appendLog('', 'Program folder changed to ' + describeStorageSelection(state.programDir, state.programDirRef) + '. Restart to load it into C:\\APP.');
      return saveState();
    }).catch(function (err) {
      appendLog('error', err.message || 'Program folder selection failed.');
    });
  }

  function clearProgramFolder() {
    importDraft = null;
    zipImportDraft = null;
    recentEditDraft = null;
    setProgramStorageSelection('', null);
    state.launchCommand = '';
    state.activeRecentProfileId = '';
    appendLog('', 'Program folder and launch script cleared.');
    return saveState();
  }

  function setupMenuBar() {
    var activeMenu = null;

    document.querySelectorAll('.menu-item').forEach(function (item) {
      item.addEventListener('click', function (e) {
        e.stopPropagation();
        var dropdown = item.querySelector('.menu-dropdown');
        if (!dropdown) return;
        if (activeMenu === dropdown) {
          dropdown.classList.remove('show');
          item.classList.remove('active');
          activeMenu = null;
        } else {
          document.querySelectorAll('.menu-dropdown').forEach(function (d) { d.classList.remove('show'); });
          document.querySelectorAll('.menu-item').forEach(function (mi) { mi.classList.remove('active'); });
          dropdown.classList.add('show');
          item.classList.add('active');
          activeMenu = dropdown;
        }
      });

      item.addEventListener('mouseenter', function () {
        if (activeMenu && activeMenu !== item.querySelector('.menu-dropdown')) {
          document.querySelectorAll('.menu-dropdown').forEach(function (d) { d.classList.remove('show'); });
          document.querySelectorAll('.menu-item').forEach(function (mi) { mi.classList.remove('active'); });
          var dropdown = item.querySelector('.menu-dropdown');
          if (dropdown) {
            dropdown.classList.add('show');
            item.classList.add('active');
            activeMenu = dropdown;
          }
        }
      });
    });

    document.addEventListener('click', function () {
      if (activeMenu) {
        document.querySelectorAll('.menu-dropdown').forEach(function (d) { d.classList.remove('show'); });
        document.querySelectorAll('.menu-item').forEach(function (mi) { mi.classList.remove('active'); });
        activeMenu = null;
      }
    });

    bindMenuActionButtons(document, function () {
      activeMenu = null;
    });
  }

  function handleMenuAction(actionName, sourceNode) {
    switch (actionName) {
      case 'start':
        startMachine('manual start').catch(function () {});
        break;
      case 'restart':
        startMachine('restart').catch(function () {});
        break;
      case 'stop':
        runtime.stop().then(function () {
          appendLog('', 'Machine stopped.');
          updateUi();
        });
        break;
      case 'close-window':
        root.DosMachineHost.window.close();
        break;
      case 'choose-program':
        chooseProgramFolder();
        break;
      case 'import-zip-program':
        importZipProgram();
        break;
      case 'import-disk-image':
        importDiskImage();
        break;
      case 'choose-shared':
        chooseSharedFolder();
        break;
      case 'refresh-shared':
        if (!runtime || !runtime.isRunning) {
          startMachine('refresh shared').catch(function () {});
        } else {
          appendLog('warn', 'Refresh Shared rebuilds the emulator from Home content.');
          startMachine('refresh shared').catch(function () {});
        }
        break;
      case 'sync-now':
        syncNow().catch(function () {});
        break;
      case 'export-profile':
        exportProfile();
        break;
      case 'import-profile':
        importProfile();
        break;
      case 'import-recent-profile':
        importRecentProfile();
        break;
      case 'use-recent-program':
        activateRecentProgram(sourceNode && sourceNode.getAttribute ? sourceNode.getAttribute('data-recent-id') : '');
        break;
      case 'use-recent-program-restart':
        activateRecentProgram(sourceNode && sourceNode.getAttribute ? sourceNode.getAttribute('data-recent-id') : '', { restart: true });
        break;
      case 'edit-recent-program':
        openRecentEdit(sourceNode && sourceNode.getAttribute ? sourceNode.getAttribute('data-recent-id') : '');
        break;
      case 'duplicate-recent-program':
        duplicateRecentProgram(sourceNode && sourceNode.getAttribute ? sourceNode.getAttribute('data-recent-id') : '');
        break;
      case 'delete-recent-program':
        deleteManagedProgram(sourceNode && sourceNode.getAttribute ? sourceNode.getAttribute('data-recent-id') : '');
        break;
      case 'open-program':
        setInspector('program', true);
        break;
      case 'open-zip-import':
        openZipImportReview();
        break;
      case 'open-import':
        openImportSetup();
        break;
      case 'open-storage':
        setInspector('storage', true);
        break;
      case 'open-display':
        setInspector('display', true);
        break;
      case 'open-compatibility':
        setInspector('compatibility', true);
        break;
      case 'open-session':
        setInspector('session', true);
        break;
      case 'open-about':
        setInspector('about', true);
        break;
      case 'clear-log':
        ui.logOutput.innerHTML = '';
        break;
      case 'toggle-inspector':
        state.inspectorOpen = !state.inspectorOpen;
        if (!state.inspectorOpen || state.inspectorSection !== 'display') {
          pendingKeyboardPadBind = '';
        }
        saveState();
        break;
      case 'toggle-log':
        toggleLogOpen();
        break;
      case 'focus-view':
        toggleFocusView();
        break;
      case 'toggle-crt-overlay':
        toggleCrtOverlay();
        break;
      case 'crt-mode-overlay':
        setCrtMode('overlay');
        break;
      case 'crt-mode-aliens-shader':
        setCrtMode('aliens-shader');
        break;
      case 'mouse-desktop':
        setMouseMode('desktop');
        break;
      case 'mouse-touchscreen':
        setMouseMode('touchscreen');
        break;
      case 'gamepad-off':
        setGamepadMode('off');
        break;
      case 'gamepad-keys':
        setGamepadMode('keys');
        break;
      case 'gamepad-mouse':
        setGamepadMode('mouse');
        break;
      case 'toggle-keyboard-pad':
        setKeyboardPadEnabled(!state.keyboardPadEnabled);
        break;
      case 'viewport-native':
        setViewportMode('native');
        break;
      case 'viewport-fit':
        setViewportMode('fit');
        break;
      case 'viewport-fill':
        setViewportMode('fill');
        break;
      case 'focus-dos':
        focusDosInput();
        break;
      case 'scale-pixelated':
        setScaleMode('pixelated');
        break;
      case 'scale-smooth':
        setScaleMode('smooth');
        break;
      case 'preset-dos-app':
        setPreset('dos-app');
        break;
      case 'preset-full-machine':
        setPreset('full-machine');
        break;
      case 'sync-restart':
        syncThenRestart();
        break;
      case 'stop-sync':
        stopAndSync();
        break;
      case 'machine-reset':
        startMachine('reset').catch(function () {});
        break;
      case 'cpu-auto':
        setCpuPreset('auto');
        break;
      case 'cpu-slow':
        setCpuPreset('slow');
        break;
      case 'cpu-normal':
        setCpuPreset('normal');
        break;
      case 'cpu-fast':
        setCpuPreset('fast');
        break;
      case 'core-auto':
        setCpuCore('auto');
        break;
      case 'core-dynamic':
        setCpuCore('dynamic');
        break;
      case 'core-normal':
        setCpuCore('normal');
        break;
      case 'core-simple':
        setCpuCore('simple');
        break;
      case 'toggle-xms':
        toggleMemoryFlag('xms');
        break;
      case 'toggle-ems':
        toggleMemoryFlag('ems');
        break;
      case 'toggle-umb':
        toggleMemoryFlag('umb');
        break;
      case 'toggle-audio-enabled':
        setAudioEnabled(state.audioEnabled === false);
        break;
      case 'toggle-gus':
        toggleAudioFlag('gus');
        break;
      case 'toggle-ipx-enabled':
        setIpxEnabled(state.ipxEnabled !== true);
        break;
      case 'graphics-svga-s3':
        setGraphicsMachine('svga_s3');
        break;
      case 'graphics-vgaonly':
        setGraphicsMachine('vgaonly');
        break;
      case 'graphics-ega':
        setGraphicsMachine('ega');
        break;
      case 'graphics-cga':
        setGraphicsMachine('cga');
        break;
      case 'output-surface':
        setRenderOutput('surface');
        break;
      case 'output-opengl':
        setRenderOutput('opengl');
        break;
      case 'output-openglnb':
        setRenderOutput('openglnb');
        break;
      case 'scaler-none':
        setRenderScaler('none');
        break;
      case 'scaler-normal2x':
        setRenderScaler('normal2x');
        break;
      case 'scaler-normal3x':
        setRenderScaler('normal3x');
        break;
      case 'frameskip-0':
        setFrameskip(0);
        break;
      case 'frameskip-1':
        setFrameskip(1);
        break;
      case 'frameskip-2':
        setFrameskip(2);
        break;
      case 'frameskip-3':
        setFrameskip(3);
        break;
      case 'toggle-aspect-correction':
        setAspectCorrection(state.aspectCorrection !== true);
        break;
      case 'toggle-pc-speaker':
        toggleAudioFlag('pcSpeaker');
        break;
      case 'sb-none':
        setSbType('none');
        break;
      case 'sb-sbpro2':
        setSbType('sbpro2');
        break;
      case 'sb-sb16':
        setSbType('sb16');
        break;
      case 'mpu-none':
        setMpu401('none');
        break;
      case 'mpu-uart':
        setMpu401('uart');
        break;
      case 'mpu-intelligent':
        setMpu401('intelligent');
        break;
      case 'compat-defaults':
        resetCompatibilityDefaults();
        break;
      case 'help-about':
        setInspector('about', true);
        break;
      case 'help-keyboard':
        showKeyboardTips();
        break;
      case 'pause':
        runtime.pause();
        appendLog('', 'Machine paused.');
        updateUi();
        break;
      case 'resume':
        runtime.resume();
        appendLog('', 'Machine resumed.');
        updateUi();
        break;
    }
  }

  function bindUi() {
    ui.appBody = document.getElementById('appBody');
    ui.inspectorPanel = document.getElementById('inspectorPanel');
    ui.inspectorTitle = document.getElementById('inspectorTitle');
    ui.inspectorCloseBtn = document.getElementById('inspectorCloseBtn');
    ui.presetSelect = document.getElementById('presetSelect');
    ui.presetDescription = document.getElementById('presetDescription');
    ui.sharedPathDisplay = document.getElementById('sharedPathDisplay');
    ui.programPathDisplay = document.getElementById('programPathDisplay');
    ui.recentImportsMenu = document.getElementById('recentImportsMenu');
    ui.recentProgramsList = document.getElementById('recentProgramsList');
    ui.recentEditSourceDisplay = document.getElementById('recentEditSourceDisplay');
    ui.recentEditTargetDisplay = document.getElementById('recentEditTargetDisplay');
    ui.recentEditLabelInput = document.getElementById('recentEditLabelInput');
    ui.recentEditIconSelect = document.getElementById('recentEditIconSelect');
    ui.recentEditTagsInput = document.getElementById('recentEditTagsInput');
    ui.recentEditNotesInput = document.getElementById('recentEditNotesInput');
    ui.recentEditModeSelect = document.getElementById('recentEditModeSelect');
    ui.recentEditMountRow = document.getElementById('recentEditMountRow');
    ui.recentEditMountTarget = document.getElementById('recentEditMountTarget');
    ui.recentEditBootRow = document.getElementById('recentEditBootRow');
    ui.recentEditBootMode = document.getElementById('recentEditBootMode');
    ui.recentEditLaunchInput = document.getElementById('recentEditLaunchInput');
    ui.zipSourceDisplay = document.getElementById('zipSourceDisplay');
    ui.zipTargetDisplay = document.getElementById('zipTargetDisplay');
    ui.zipSummaryDisplay = document.getElementById('zipSummaryDisplay');
    ui.zipLabelInput = document.getElementById('zipLabelInput');
    ui.zipIconSelect = document.getElementById('zipIconSelect');
    ui.zipModeSelect = document.getElementById('zipModeSelect');
    ui.zipCandidateSelect = document.getElementById('zipCandidateSelect');
    ui.zipLaunchInput = document.getElementById('zipLaunchInput');
    ui.importSourceDisplay = document.getElementById('importSourceDisplay');
    ui.importTargetDisplay = document.getElementById('importTargetDisplay');
    ui.importSummaryDisplay = document.getElementById('importSummaryDisplay');
    ui.importLabelInput = document.getElementById('importLabelInput');
    ui.importIconSelect = document.getElementById('importIconSelect');
    ui.importModeSelect = document.getElementById('importModeSelect');
    ui.importMountRow = document.getElementById('importMountRow');
    ui.importMountTarget = document.getElementById('importMountTarget');
    ui.importBootRow = document.getElementById('importBootRow');
    ui.importBootMode = document.getElementById('importBootMode');
    ui.importLaunchInput = document.getElementById('importLaunchInput');
    ui.launchCommandInput = document.getElementById('launchCommandInput');
    ui.runtimeStatus = document.getElementById('runtimeStatus');
    ui.runtimeSource = document.getElementById('runtimeSource');
    ui.lastImportDisplay = document.getElementById('lastImportDisplay');
    ui.lastSyncDisplay = document.getElementById('lastSyncDisplay');
    ui.menuStatus = document.getElementById('menuStatus');
    ui.logOutput = document.getElementById('logOutput');
    ui.startBtn = document.getElementById('startBtn');
    ui.restartBtn = document.getElementById('restartBtn');
    ui.stopBtn = document.getElementById('stopBtn');
    ui.pauseBtn = document.getElementById('pauseBtn');
    ui.resumeBtn = document.getElementById('resumeBtn');
    ui.fullscreenBtn = document.getElementById('fullscreenBtn');
    ui.crtOverlayBtn = document.getElementById('crtOverlayBtn');
    ui.crtModeSelect = document.getElementById('crtModeSelect');
    ui.viewportModeSelect = document.getElementById('viewportModeSelect');
    ui.mouseModeSelect = document.getElementById('mouseModeSelect');
    ui.gamepadModeSelect = document.getElementById('gamepadModeSelect');
    ui.keyboardPadEnabledCheckbox = document.getElementById('keyboardPadEnabledCheckbox');
    ui.keyboardPadCaptureHint = document.getElementById('keyboardPadCaptureHint');
    ui.keyboardPadBindButtons = Object.create(null);
    ui.keyboardPadClearButtons = Object.create(null);
    ui.cpuPresetSelect = document.getElementById('cpuPresetSelect');
    ui.cpuCoreSelect = document.getElementById('cpuCoreSelect');
    ui.xmsCheckbox = document.getElementById('xmsCheckbox');
    ui.emsCheckbox = document.getElementById('emsCheckbox');
    ui.umbCheckbox = document.getElementById('umbCheckbox');
    ui.graphicsMachineSelect = document.getElementById('graphicsMachineSelect');
    ui.renderOutputSelect = document.getElementById('renderOutputSelect');
    ui.renderScalerSelect = document.getElementById('renderScalerSelect');
    ui.frameskipSelect = document.getElementById('frameskipSelect');
    ui.aspectCorrectionCheckbox = document.getElementById('aspectCorrectionCheckbox');
    ui.audioEnabledCheckbox = document.getElementById('audioEnabledCheckbox');
    ui.sbTypeSelect = document.getElementById('sbTypeSelect');
    ui.gusCheckbox = document.getElementById('gusCheckbox');
    ui.pcSpeakerCheckbox = document.getElementById('pcSpeakerCheckbox');
    ui.mpu401Select = document.getElementById('mpu401Select');
    ui.ipxEnabledCheckbox = document.getElementById('ipxEnabledCheckbox');
    ui.ipxBackendHostInput = document.getElementById('ipxBackendHostInput');
    ui.ipxRoomInput = document.getElementById('ipxRoomInput');
    ui.restartApplyBtn = document.getElementById('restartApplyBtn');
    ui.compatDefaultsBtn = document.getElementById('compatDefaultsBtn');
    ui.chooseSharedBtn = document.getElementById('chooseSharedBtn');
    ui.refreshSharedBtn = document.getElementById('refreshSharedBtn');
    ui.syncBtn = document.getElementById('syncBtn');
    ui.ensureDirBtn = document.getElementById('ensureDirBtn');
    ui.chooseProgramBtn = document.getElementById('chooseProgramBtn');
    ui.importZipBtn = document.getElementById('importZipBtn');
    ui.importImageBtn = document.getElementById('importImageBtn');
    ui.clearProgramBtn = document.getElementById('clearProgramBtn');
    ui.saveLaunchBtn = document.getElementById('saveLaunchBtn');
    ui.clearLogBtn = document.getElementById('clearLogBtn');
    ui.pixelatedBtn = document.getElementById('pixelatedBtn');
    ui.smoothBtn = document.getElementById('smoothBtn');
    ui.syncRestartBtn = document.getElementById('syncRestartBtn');
    ui.stopSyncBtn = document.getElementById('stopSyncBtn');
    ui.applyRecentEditBtn = document.getElementById('applyRecentEditBtn');
    ui.applyRecentEditRestartBtn = document.getElementById('applyRecentEditRestartBtn');
    ui.duplicateRecentEditBtn = document.getElementById('duplicateRecentEditBtn');
    ui.deleteRecentEditBtn = document.getElementById('deleteRecentEditBtn');
    ui.exportRecentEditBtn = document.getElementById('exportRecentEditBtn');
    ui.importRecentProfileBtn = document.getElementById('importRecentProfileBtn');
    ui.applyZipImportBtn = document.getElementById('applyZipImportBtn');
    ui.applyZipImportRestartBtn = document.getElementById('applyZipImportRestartBtn');
    ui.clearZipImportBtn = document.getElementById('clearZipImportBtn');
    ui.applyImportBtn = document.getElementById('applyImportBtn');
    ui.applyImportRestartBtn = document.getElementById('applyImportRestartBtn');
    ui.dosStage = document.getElementById('dosStage');

    root.DosMachinePresets.all().forEach(function (preset) {
      var option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.label;
      ui.presetSelect.appendChild(option);
    });

    ui.presetSelect.addEventListener('change', function () { setPreset(ui.presetSelect.value); });
    ui.startBtn.addEventListener('click', function () { startMachine('manual start').catch(function () {}); });
    ui.restartBtn.addEventListener('click', function () { startMachine('restart').catch(function () {}); });
    ui.stopBtn.addEventListener('click', function () {
      runtime.stop().then(function () {
        appendLog('', 'Machine stopped.');
        updateUi();
      });
    });
    ui.pauseBtn.addEventListener('click', function () {
      runtime.pause();
      appendLog('', 'Machine paused.');
      updateUi();
    });
    ui.resumeBtn.addEventListener('click', function () {
      runtime.resume();
      appendLog('', 'Machine resumed.');
      updateUi();
    });
    ui.fullscreenBtn.addEventListener('click', function () { toggleFocusView(); });
    ui.crtOverlayBtn.addEventListener('click', function () { toggleCrtOverlay(); });
    if (ui.crtModeSelect) {
      ui.crtModeSelect.addEventListener('change', function () { setCrtMode(ui.crtModeSelect.value); });
    }
    ui.viewportModeSelect.addEventListener('change', function () { setViewportMode(ui.viewportModeSelect.value); });
    ui.mouseModeSelect.addEventListener('change', function () { setMouseMode(ui.mouseModeSelect.value); });
    ui.gamepadModeSelect.addEventListener('change', function () { setGamepadMode(ui.gamepadModeSelect.value); });
    if (ui.keyboardPadEnabledCheckbox) {
      ui.keyboardPadEnabledCheckbox.addEventListener('change', function () { setKeyboardPadEnabled(ui.keyboardPadEnabledCheckbox.checked); });
    }
    ui.cpuPresetSelect.addEventListener('change', function () { setCpuPreset(ui.cpuPresetSelect.value); });
    ui.cpuCoreSelect.addEventListener('change', function () { setCpuCore(ui.cpuCoreSelect.value); });
    ui.xmsCheckbox.addEventListener('change', function () { toggleMemoryFlag('xms'); });
    ui.emsCheckbox.addEventListener('change', function () { toggleMemoryFlag('ems'); });
    ui.umbCheckbox.addEventListener('change', function () { toggleMemoryFlag('umb'); });
    ui.graphicsMachineSelect.addEventListener('change', function () { setGraphicsMachine(ui.graphicsMachineSelect.value); });
    ui.renderOutputSelect.addEventListener('change', function () { setRenderOutput(ui.renderOutputSelect.value); });
    ui.renderScalerSelect.addEventListener('change', function () { setRenderScaler(ui.renderScalerSelect.value); });
    ui.frameskipSelect.addEventListener('change', function () { setFrameskip(ui.frameskipSelect.value); });
    ui.aspectCorrectionCheckbox.addEventListener('change', function () { setAspectCorrection(ui.aspectCorrectionCheckbox.checked); });
    ui.audioEnabledCheckbox.addEventListener('change', function () { setAudioEnabled(ui.audioEnabledCheckbox.checked); });
    ui.sbTypeSelect.addEventListener('change', function () { setSbType(ui.sbTypeSelect.value); });
    ui.gusCheckbox.addEventListener('change', function () { toggleAudioFlag('gus'); });
    ui.pcSpeakerCheckbox.addEventListener('change', function () { toggleAudioFlag('pcSpeaker'); });
    ui.mpu401Select.addEventListener('change', function () { setMpu401(ui.mpu401Select.value); });
    ui.ipxEnabledCheckbox.addEventListener('change', function () { setIpxEnabled(ui.ipxEnabledCheckbox.checked); });
    ui.ipxBackendHostInput.addEventListener('change', function () { setIpxBackendHost(ui.ipxBackendHostInput.value); });
    ui.ipxRoomInput.addEventListener('change', function () { setIpxRoom(ui.ipxRoomInput.value); });
    ui.restartApplyBtn.addEventListener('click', function () { startMachine('apply compatibility settings').catch(function () {}); });
    ui.compatDefaultsBtn.addEventListener('click', function () { resetCompatibilityDefaults(); });
    ui.chooseSharedBtn.addEventListener('click', function () { chooseSharedFolder(); });
    ui.refreshSharedBtn.addEventListener('click', function () { handleMenuAction('refresh-shared'); });
    ui.syncBtn.addEventListener('click', function () { syncNow().catch(function () {}); });
    ui.ensureDirBtn.addEventListener('click', function () {
      ensureSharedStorageDirectory().then(function () {
        appendLog('', 'Ensured ' + describeStorageSelection(state.sharedDir, state.sharedDirRef) + '.');
      }).catch(function (err) {
        appendLog('error', err.message || 'Could not create the storage folder.');
      });
    });
    ui.chooseProgramBtn.addEventListener('click', function () { chooseProgramFolder(); });
    ui.importZipBtn.addEventListener('click', function () { importZipProgram(); });
    ui.importImageBtn.addEventListener('click', function () { importDiskImage(); });
    ui.recentEditLabelInput.addEventListener('input', function () {
      if (!recentEditDraft) return;
      recentEditDraft.displayLabel = normalizeDisplayLabel(ui.recentEditLabelInput.value, recentEditDraft.displayLabel || recentEditDraft.sourceLabel);
    });
    ui.recentEditIconSelect.addEventListener('change', function () {
      updateRecentEditDraftFromUi();
      updateUi();
    });
    ui.recentEditTagsInput.addEventListener('input', function () {
      if (!recentEditDraft) return;
      recentEditDraft.tags = normalizeProfileTags(ui.recentEditTagsInput.value);
    });
    ui.recentEditNotesInput.addEventListener('input', function () {
      if (!recentEditDraft) return;
      recentEditDraft.notes = normalizeProfileNotes(ui.recentEditNotesInput.value);
    });
    ui.recentEditModeSelect.addEventListener('change', function () {
      updateRecentEditDraftFromUi();
      updateUi();
    });
    ui.recentEditMountTarget.addEventListener('change', function () {
      updateRecentEditDraftFromUi();
      updateUi();
    });
    ui.recentEditBootMode.addEventListener('change', function () {
      updateRecentEditDraftFromUi();
      updateUi();
    });
    ui.recentEditLaunchInput.addEventListener('input', function () {
      if (!recentEditDraft) return;
      recentEditDraft.launchCommand = normalizeLaunchCommand(ui.recentEditLaunchInput.value);
    });
    ui.applyRecentEditBtn.addEventListener('click', function () { applyRecentEditDraft({ restart: false }); });
    ui.applyRecentEditRestartBtn.addEventListener('click', function () { applyRecentEditDraft({ restart: true }); });
    ui.duplicateRecentEditBtn.addEventListener('click', function () {
      if (!recentEditDraft) return;
      duplicateRecentProgram(recentEditDraft.profileId);
    });
    ui.deleteRecentEditBtn.addEventListener('click', function () {
      if (!recentEditDraft) return;
      deleteManagedProgram(recentEditDraft.profileId);
    });
    ui.exportRecentEditBtn.addEventListener('click', function () {
      if (!recentEditDraft) return;
      exportRecentProfile(recentEditDraft.profileId);
    });
    ui.importRecentProfileBtn.addEventListener('click', function () {
      importRecentProfile();
    });
    ui.zipLabelInput.addEventListener('input', function () {
      if (!zipImportDraft) return;
      zipImportDraft.displayLabel = normalizeDisplayLabel(ui.zipLabelInput.value, zipImportDraft.displayLabel || zipImportDraft.sourceLabel);
    });
    ui.zipIconSelect.addEventListener('change', function () {
      updateZipImportDraftFromUi();
      updateUi();
    });
    ui.zipModeSelect.addEventListener('change', function () {
      updateZipImportDraftFromUi();
      updateUi();
    });
    ui.zipCandidateSelect.addEventListener('change', function () {
      if (!zipImportDraft) return;
      if (ui.zipCandidateSelect.value) {
        ui.zipLaunchInput.value = ui.zipCandidateSelect.value;
        zipImportDraft.launchCommand = normalizeLaunchCommand(ui.zipLaunchInput.value);
      }
    });
    ui.zipLaunchInput.addEventListener('input', function () {
      if (!zipImportDraft) return;
      zipImportDraft.launchCommand = normalizeLaunchCommand(ui.zipLaunchInput.value);
    });
    ui.applyZipImportBtn.addEventListener('click', function () { applyZipImportDraft({ restart: false }); });
    ui.applyZipImportRestartBtn.addEventListener('click', function () { applyZipImportDraft({ restart: true }); });
    ui.clearZipImportBtn.addEventListener('click', function () { clearZipImportDraft(); });
    ui.importLabelInput.addEventListener('input', function () {
      if (!importDraft) return;
      importDraft.displayLabel = normalizeDisplayLabel(ui.importLabelInput.value, importDraft.displayLabel || importDraft.sourceLabel);
    });
    ui.importIconSelect.addEventListener('change', function () {
      updateImportDraftFromUi();
      updateUi();
    });
    ui.importModeSelect.addEventListener('change', function () {
      updateImportDraftFromUi();
      updateUi();
    });
    ui.importMountTarget.addEventListener('change', function () {
      updateImportDraftFromUi();
      updateUi();
    });
    ui.importBootMode.addEventListener('change', function () {
      updateImportDraftFromUi();
      updateUi();
    });
    ui.importLaunchInput.addEventListener('input', function () {
      if (!importDraft) return;
      importDraft.launchCommand = normalizeLaunchCommand(ui.importLaunchInput.value);
    });
    ui.applyImportBtn.addEventListener('click', function () { applyImportDraft({ restart: false }); });
    ui.applyImportRestartBtn.addEventListener('click', function () { applyImportDraft({ restart: true }); });
    ui.clearProgramBtn.addEventListener('click', function () { clearProgramFolder(); });
    document.querySelectorAll('[data-keypad-bind]').forEach(function (button) {
      var controlId = button.getAttribute('data-keypad-bind') || '';
      ui.keyboardPadBindButtons[controlId] = button;
      button.addEventListener('click', function () {
        beginKeyboardPadCapture(controlId);
      });
    });
    document.querySelectorAll('[data-keypad-clear]').forEach(function (button) {
      var controlId = button.getAttribute('data-keypad-clear') || '';
      ui.keyboardPadClearButtons[controlId] = button;
      button.addEventListener('click', function () {
        clearKeyboardPadBinding(controlId);
      });
    });
    document.addEventListener('keydown', function (event) {
      if (!pendingKeyboardPadBind) return;
      handleKeyboardPadCapture(event);
    }, true);
    ui.recentProgramsList.addEventListener('click', function (event) {
      var button = event.target && event.target.closest ? event.target.closest('[data-recent-action]') : null;
      if (!button) return;
      var profileId = button.getAttribute('data-recent-id') || '';
      var action = button.getAttribute('data-recent-action') || '';
      if (!profileId) return;
      if (action === 'use') {
        activateRecentProgram(profileId);
      } else if (action === 'use-restart') {
        activateRecentProgram(profileId, { restart: true });
      } else if (action === 'edit') {
        openRecentEdit(profileId);
      } else if (action === 'duplicate') {
        duplicateRecentProgram(profileId);
      } else if (action === 'delete-disk') {
        deleteManagedProgram(profileId);
      } else if (action === 'forget') {
        forgetRecentProgram(profileId);
      }
    });
    ui.saveLaunchBtn.addEventListener('click', function () { saveLaunchCommand(); });
    ui.launchCommandInput.addEventListener('change', function () { saveLaunchCommand(); });
    ui.clearLogBtn.addEventListener('click', function () { ui.logOutput.innerHTML = ''; });
    ui.pixelatedBtn.addEventListener('click', function () { setScaleMode('pixelated'); });
    ui.smoothBtn.addEventListener('click', function () { setScaleMode('smooth'); });
    ui.syncRestartBtn.addEventListener('click', function () { syncThenRestart(); });
    ui.stopSyncBtn.addEventListener('click', function () { stopAndSync(); });
    ui.inspectorCloseBtn.addEventListener('click', function () {
      state.inspectorOpen = false;
      pendingKeyboardPadBind = '';
      saveState();
    });

    setupMenuBar();
  }

  function init() {
    runtime = new root.DosMachineRuntime(document.getElementById('dosStage'), document.getElementById('emptyOverlay'));
    bindUi();
    if (typeof root.DosMachineAliensCrtDisplay === 'function') {
      shaderDisplay = new root.DosMachineAliensCrtDisplay({
        stageEl: document.getElementById('dosStage'),
        screenEl: document.getElementById('dosScreen'),
        outputCanvas: document.getElementById('dosEffectScreen'),
        onReady: function () {
          appendLog('', 'Aliens shader active.');
        },
        onError: function (message) {
          appendLog('warn', 'Aliens shader disabled: ' + String(message || 'unknown error'));
        }
      });
    }
    root.DosMachineConfigStore.load().then(function (loaded) {
      state = loaded;
      state.sharedDir = normalizeStorageSelection(state.sharedDir, root.DosMachineConfigStore.defaults.sharedDir);
      state.sharedDirRef = normalizeStorageRef(state.sharedDirRef, state.sharedDir);
      state.programDir = normalizeStorageSelection(state.programDir, '');
      state.programDirRef = normalizeStorageRef(state.programDirRef, state.programDir);
      state.keyboardPadEnabled = state.keyboardPadEnabled === true;
      state.keyboardPadMap = normalizeKeyboardPadMap(state.keyboardPadMap);
      state.crtMode = normalizeCrtMode(state.crtMode);
      state.recentPrograms = normalizeRecentPrograms(state.recentPrograms);
      updateUi();
      appendLog('', 'Configuration loaded.');
      return startMachine('initial boot');
    }).catch(function (err) {
      appendLog('error', err.message || 'Initialization failed.');
      updateUi();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
