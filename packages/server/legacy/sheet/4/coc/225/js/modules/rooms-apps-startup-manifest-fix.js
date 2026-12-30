(function () {
  'use strict';

  var BUILD = '1.3.1';
  var CHECKBOX_SELECTOR = 'input[type="checkbox"][data-manifest-url], input[type="checkbox"][data-manifesturl]';
  var SAVE_BUTTON_IDS = [
    'roomManagerSaveDraft',
    'roomManagerApply',
    'roomManagerShareSaveDraft',
    'roomManagerPublishManifestServer',
    'roomManagerShareSetup'
  ];
  var DIRECT_DB_SAVE_ENABLED = false;
  var LEGACY_STORAGE_KEY = 'vellum.roomAppsStartupManifestFix.v1';

  var lastState = null;
  var lastRoomId = '';
  var lastSaveResult = null;
  var trace = [];

  function pushTrace(entry) {
    entry.time = new Date().toISOString();
    trace.push(entry);
    if (trace.length > 100) trace.shift();
  }

  function removeLegacyStorageFallback() {
    try {
      if (window.localStorage) window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch (err) {}
  }

  function asArray(value) {
    return Array.isArray(value) ? value.filter(Boolean).map(String) : [];
  }

  function unique(values) {
    var seen = new Set();
    var out = [];
    asArray(values).forEach(function (value) {
      var normalized = value.trim();
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
      }
    });
    return out;
  }

  function normalizedState(state) {
    return {
      enabledManifestUrls: unique(state && state.enabledManifestUrls),
      requiredManifestUrls: unique(state && state.requiredManifestUrls)
    };
  }

  function manifestUrlFor(input) {
    if (!input) return '';
    return String(
      input.dataset && (input.dataset.manifestUrl || input.dataset.manifesturl) ||
      input.getAttribute('data-manifest-url') ||
      input.getAttribute('data-manifesturl') ||
      ''
    ).trim();
  }

  function roomManagerRoot() {
    var anchor =
      document.getElementById('closeRoomManager') ||
      document.getElementById('roomManagerSaveDraft') ||
      document.getElementById('roomManagerApply');

    if (!anchor) return document;

    return anchor.closest(
      '.window, .desktop-window, .os-window, .program-window, .panel, [data-window], [role="dialog"]'
    ) || document;
  }

  function getControls() {
    var root = roomManagerRoot();
    return Array.prototype.slice.call(root.querySelectorAll(CHECKBOX_SELECTOR))
      .filter(function (input) {
        return manifestUrlFor(input);
      });
  }

  function labelTextFor(input) {
    var text = '';
    if (!input) return text;

    var parentLabel = input.closest('label');
    if (parentLabel) text += ' ' + parentLabel.textContent;

    var row = input.closest('tr, td, th, .rm-app-row, .room-manager-app-row, .app-row, .setting-row, .form-row');
    if (row) text += ' ' + row.textContent;

    return text.toLowerCase();
  }

  function roleFor(input, indexInGroup) {
    var role = String(
      input.dataset && (input.dataset.role || input.dataset.field || input.dataset.appField || input.dataset.rmField) ||
      input.getAttribute('aria-label') ||
      ''
    ).toLowerCase();
    var text = role + ' ' + labelTextFor(input);

    if (text.indexOf('required') !== -1 || text.indexOf('require') !== -1) return 'required';
    if (text.indexOf('enabled') !== -1 || text.indexOf('enable') !== -1) return 'enabled';

    return indexInGroup === 0 ? 'enabled' : 'required';
  }

  function groupedControls() {
    var groups = new Map();
    getControls().forEach(function (input) {
      var url = manifestUrlFor(input);
      if (!groups.has(url)) groups.set(url, []);
      groups.get(url).push(input);
    });
    return groups;
  }

  function readStateFromDom() {
    var enabled = [];
    var required = [];

    groupedControls().forEach(function (inputs, url) {
      inputs.forEach(function (input, index) {
        if (input.checked && roleFor(input, index) === 'required') {
          required.push(url);
        } else if (input.checked) {
          enabled.push(url);
        }
      });
    });

    lastState = normalizedState({
      enabledManifestUrls: enabled,
      requiredManifestUrls: required
    });
    return lastState;
  }

  function urlRoomId() {
    try {
      return new URL(window.location.href).searchParams.get('room') || '';
    } catch (err) {
      return '';
    }
  }

  function shareRoomId() {
    var input = document.getElementById('roomManagerShareManifestUrl');
    return String(
      input && input.dataset && input.dataset.roomId ||
      input && input.getAttribute && (input.getAttribute('data-room-id') || input.getAttribute('data-roomid')) ||
      ''
    );
  }

  function selectedRoomIdFromDom() {
    var root = roomManagerRoot();
    var candidates = Array.prototype.slice.call(root.querySelectorAll('[data-room-id], [data-roomid]'));
    var selected = candidates.find(function (node) {
      var className = String(node.className || '').toLowerCase();
      return node.getAttribute('aria-selected') === 'true' ||
        className.indexOf('selected') !== -1 ||
        className.indexOf('active') !== -1 ||
        className.indexOf('current') !== -1;
    });

    return selected
      ? selected.getAttribute('data-room-id') || selected.getAttribute('data-roomid') || ''
      : '';
  }

  function activeRoomIdFromApi() {
    var api = window.rooms || {};
    var names = ['getSelectedRoomId', 'getCurrentRoomId', 'getActiveRoomId', 'getActiveId'];

    for (var i = 0; i < names.length; i += 1) {
      if (typeof api[names[i]] === 'function') {
        try {
          var value = api[names[i]]();
          if (value) return String(value);
        } catch (err) {}
      }
    }

    return String(api.selectedRoomId || api.currentRoomId || api.activeRoomId || '');
  }

  function targetRoomId() {
    // URL room wins because the native active-room state can be stale, as seen in the trace.
    var id = urlRoomId() || shareRoomId() || selectedRoomIdFromDom() || activeRoomIdFromApi() || lastRoomId;
    if (id) lastRoomId = id;
    return id;
  }

  function idbRequest(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
    });
  }

  function idbTransactionDone(tx) {
    return new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onabort = function () { reject(tx.error || new Error('IndexedDB transaction aborted')); };
      tx.onerror = function () { reject(tx.error || new Error('IndexedDB transaction failed')); };
    });
  }

  function openDb(name) {
    return idbRequest(indexedDB.open(name));
  }

  async function listDatabases() {
    if (indexedDB.databases) {
      var dbs = await indexedDB.databases();
      return dbs.map(function (db) { return db.name; }).filter(Boolean);
    }
    return [];
  }

  function getAllFromStore(db, storeName) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(storeName, 'readonly');
      var store = tx.objectStore(storeName);
      var rows = [];
      var request = store.openCursor();

      request.onsuccess = function () {
        var cursor = request.result;
        if (!cursor) {
          resolve(rows);
          return;
        }
        rows.push(cursor.value);
        cursor.continue();
      };
      request.onerror = function () { reject(request.error); };
    });
  }

  function findRegistryRows(rows, roomId) {
    return rows.filter(function (row) {
      return row && row.path && /\/_registry\.json$/.test(row.path) &&
        typeof row.data === 'string' &&
        row.data.indexOf(roomId) !== -1;
    });
  }

  function parseJson(data) {
    try {
      return JSON.parse(data);
    } catch (err) {
      return null;
    }
  }

  function stringifyJson(value) {
    return JSON.stringify(value, null, 2);
  }

  function applyStateToRoom(room, roomId, state) {
    if (!room || typeof room !== 'object') return false;
    state = normalizedState(state);

    room.type = room.type || 'room';
    room.schema = room.schema || 'room.v1';
    room.id = room.id || roomId;
    if (!room.apps || typeof room.apps !== 'object') room.apps = {};

    room.apps.enabledManifestUrls = state.enabledManifestUrls.slice();
    room.apps.requiredManifestUrls = state.requiredManifestUrls.slice();
    room.updatedAt = new Date().toISOString();

    return true;
  }

  function roomFileFromRegistry(registry, roomId) {
    if (!registry || !Array.isArray(registry.rooms)) return '';
    var entry = registry.rooms.find(function (room) {
      return room && String(room.id) === String(roomId);
    });
    return entry && entry.file || '';
  }

  function usernameFromPath(path) {
    var match = String(path || '').match(/system\/rooms\/users\/([^/]+)\//);
    return match ? match[1] : '';
  }

  async function putRows(db, operations) {
    var storeNames = Array.from(new Set(operations.map(function (op) { return op.store; })));
    var tx = db.transaction(storeNames, 'readwrite');
    operations.forEach(function (op) {
      tx.objectStore(op.store).put(op.value);
    });
    await idbTransactionDone(tx);
  }

  async function saveRoomAppsStateToDb(db, roomId, state) {
    var storeNames = Array.prototype.slice.call(db.objectStoreNames);
    if (storeNames.indexOf('blobs') === -1) return null;

    var blobRows = await getAllFromStore(db, 'blobs');
    var registries = findRegistryRows(blobRows, roomId);
    var now = Date.now();
    var operations = [];
    var roomFile = '';
    var username = '';
    var registryUpdated = false;

    registries.some(function (registryRow) {
      var registry = parseJson(registryRow.data);
      roomFile = roomFileFromRegistry(registry, roomId);
      username = usernameFromPath(registryRow.path);

      if (roomFile && registry && Array.isArray(registry.rooms)) {
        registry.updatedAt = new Date(now).toISOString();
        registry.rooms.forEach(function (room) {
          if (room && String(room.id) === String(roomId)) {
            room.updatedAt = registry.updatedAt;
          }
        });
        operations.push({
          store: 'blobs',
          value: Object.assign({}, registryRow, {
            data: stringifyJson(registry)
          })
        });
        registryUpdated = true;
        return true;
      }
      return false;
    });

    if (!roomFile) {
      var direct = blobRows.find(function (row) {
        return row && row.path && row.path.slice(-('/' + roomId + '.room.json').length) === '/' + roomId + '.room.json';
      });
      roomFile = direct && direct.path || '';
      username = username || usernameFromPath(roomFile);
    }

    if (!roomFile) return null;

    var roomBlob = blobRows.find(function (row) {
      return row && row.path === roomFile;
    });
    if (!roomBlob) return null;

    var room = parseJson(roomBlob.data);
    if (!room) return null;

    applyStateToRoom(room, roomId, state);
    var roomData = stringifyJson(room);
    operations.push({
      store: 'blobs',
      value: Object.assign({}, roomBlob, {
        data: roomData
      })
    });

    if (storeNames.indexOf('metadata') !== -1) {
      var metadataRows = await getAllFromStore(db, 'metadata');
      var roomMeta = metadataRows.find(function (row) {
        return row && row.path === roomFile;
      });
      if (roomMeta) {
        operations.push({
          store: 'metadata',
          value: Object.assign({}, roomMeta, {
            size: roomData.length,
            modified: now,
            appId: roomMeta.appId || 'rooms',
            mimeType: roomMeta.mimeType || 'application/json'
          })
        });
      }
    }

    if (storeNames.indexOf('versions') !== -1) {
      operations.push({
        store: 'versions',
        value: {
          id: roomFile + '__v' + now,
          filePath: roomFile,
          timestamp: now,
          size: roomData.length,
          mimeType: 'application/json',
          data: roomData
        }
      });
    }

    if (storeNames.indexOf('kv') !== -1) {
      operations.push({ store: 'kv', value: { key: 'coc_active_room_id', value: roomId } });
      operations.push({ store: 'kv', value: { key: 'coc_active_room_state', value: JSON.stringify({ roomId: roomId, ts: now }) } });
      if (username) {
        operations.push({
          store: 'kv',
          value: {
            key: username + '/__vellumos_rooms_local_dirty____' + username,
            value: JSON.stringify({ ts: now, reason: 'saveRoom:' + roomId })
          }
        });
      }
    }

    if (!operations.length) return null;
    await putRows(db, operations);

    return {
      db: db.name,
      roomId: roomId,
      roomFile: roomFile,
      username: username,
      registryUpdated: registryUpdated,
      operations: operations.map(function (op) { return op.store; })
    };
  }

  async function saveNow(reason) {
    var roomId = targetRoomId();
    var state = readStateFromDom();
    var result = {
      build: BUILD,
      reason: reason || '',
      roomId: roomId,
      state: state,
      saved: false,
      attempts: [],
      error: ''
    };
    if (!DIRECT_DB_SAVE_ENABLED) {
      result.skipped = true;
      result.error = 'Direct IndexedDB app-state save is disabled; native room save owns Apps & Startup.';
      lastSaveResult = result;
      pushTrace({ kind: 'saveNow-skipped', result: result });
      return result;
    }

    if (!roomId) {
      result.error = 'No room id resolved';
      lastSaveResult = result;
      return result;
    }

    try {
      var names = await listDatabases();
      for (var i = 0; i < names.length; i += 1) {
        var db = null;
        try {
          db = await openDb(names[i]);
          var attempt = await saveRoomAppsStateToDb(db, roomId, state);
          if (attempt) {
            result.saved = true;
            result.attempts.push(attempt);
          }
        } catch (err) {
          result.attempts.push({ db: names[i], error: err && err.message || String(err) });
        } finally {
          if (db) db.close();
        }
      }
    } catch (err2) {
      result.error = err2 && err2.message || String(err2);
    }

    lastSaveResult = result;
    pushTrace({ kind: 'saveNow', result: result });
    return result;
  }

  function scheduleSave(reason) {
    saveNow(reason + ':before');
    setTimeout(function () { saveNow(reason + ':after-100'); }, 100);
    setTimeout(function () { saveNow(reason + ':after-700'); }, 700);
  }

  async function hydrateFromRoomFile() {
    var roomId = targetRoomId();
    if (!roomId || !getControls().length) return null;

    var names = await listDatabases();
    for (var i = 0; i < names.length; i += 1) {
      var db = null;
      try {
        db = await openDb(names[i]);
        var storeNames = Array.prototype.slice.call(db.objectStoreNames);
        if (storeNames.indexOf('blobs') === -1) continue;

        var rows = await getAllFromStore(db, 'blobs');
        var registries = findRegistryRows(rows, roomId);
        var roomFile = '';

        registries.some(function (registryRow) {
          var registry = parseJson(registryRow.data);
          roomFile = roomFileFromRegistry(registry, roomId);
          return !!roomFile;
        });

        var roomRow = rows.find(function (row) {
          return row && row.path && (row.path === roomFile || row.path.slice(-('/' + roomId + '.room.json').length) === '/' + roomId + '.room.json');
        });
        var room = roomRow && parseJson(roomRow.data);
        if (room && room.apps) {
          applyStateToDom(normalizedState(room.apps));
          return { db: db.name, roomId: roomId, roomFile: roomRow.path, state: normalizedState(room.apps) };
        }
      } catch (err) {
        pushTrace({ kind: 'hydrate-error', db: names[i], error: err && err.message || String(err) });
      } finally {
        if (db) db.close();
      }
    }

    return null;
  }

  function applyStateToDom(state) {
    state = normalizedState(state);
    var enabled = new Set(state.enabledManifestUrls);
    var required = new Set(state.requiredManifestUrls);

    groupedControls().forEach(function (inputs, url) {
      inputs.forEach(function (input, index) {
        input.checked = roleFor(input, index) === 'required'
          ? required.has(url)
          : enabled.has(url);
      });
    });
    lastState = state;
  }

  function handleChange(event) {
    var target = event.target;
    if (!target || !target.matches || !target.matches(CHECKBOX_SELECTOR)) return;
    readStateFromDom();
  }

  function handleClick(event) {
    var target = event.target && event.target.closest && event.target.closest('button, input, [role="button"]');
    if (!target) return;

    var id = target.id || '';
    var text = String(target.textContent || '').trim();
    var isSave = SAVE_BUTTON_IDS.indexOf(id) !== -1 ||
      /^Apply|Save|Publish|Generate Player Link/i.test(text);
    var isAppsTab = /Apps\s*&\s*Startup/i.test(text);

    if (isSave) scheduleSave(id || text || 'save');
    if (isAppsTab) setTimeout(hydrateFromRoomFile, 80);
  }

  function install() {
    removeLegacyStorageFallback();
    setTimeout(hydrateFromRoomFile, 300);
  }

  document.addEventListener('change', handleChange, true);
  document.addEventListener('click', handleClick, true);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', install, { once: true });
  } else {
    install();
  }

  window.__vellumRoomAppsStartupManifestFix = {
    build: BUILD,
    readStateFromDom: readStateFromDom,
    targetRoomId: targetRoomId,
    hydrate: hydrateFromRoomFile,
    saveNow: saveNow,
    clearTrace: function () { trace.length = 0; },
    dumpTrace: function () { return trace.slice(); },
    get lastState() { return lastState; },
    get lastSaveResult() { return lastSaveResult; }
  };
})();
