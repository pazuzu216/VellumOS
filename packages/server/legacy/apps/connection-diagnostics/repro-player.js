(function (root) {
  'use strict';

  var SCHEMA = 'tsim-reproducible-event-log-v1';

  function canonicalJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
    return '{' + Object.keys(value).sort().map(function (key) {
      return JSON.stringify(key) + ':' + canonicalJson(value[key]);
    }).join(',') + '}';
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function record(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  function merge(target, patch) {
    var result = Object.assign({}, record(target));
    Object.keys(record(patch)).sort().forEach(function (key) {
      var next = patch[key];
      if (
        next && typeof next === 'object' && !Array.isArray(next) &&
        result[key] && typeof result[key] === 'object' && !Array.isArray(result[key])
      ) {
        result[key] = merge(result[key], next);
      } else {
        result[key] = next;
      }
    });
    return result;
  }

  function hex(bytes) {
    return Array.prototype.map.call(new Uint8Array(bytes), function (byte) {
      return byte.toString(16).padStart(2, '0');
    }).join('');
  }

  async function sha256(value) {
    if (!root.crypto || !root.crypto.subtle || typeof root.TextEncoder !== 'function') {
      throw new Error('Nettleseren mangler lokal SHA-256-validering');
    }
    var bytes = new root.TextEncoder().encode(String(value));
    return 'sha256:' + hex(await root.crypto.subtle.digest('SHA-256', bytes));
  }

  function eventOffset(event) {
    return Math.max(0, Number(event && event.offsetMs) || 0);
  }

  function sortedEvents(recording) {
    return recording.events.slice().sort(function (left, right) {
      return eventOffset(left) - eventOffset(right) ||
        (Number(left.sequence) || 0) - (Number(right.sequence) || 0);
    });
  }

  function reduceEvent(state, event) {
    if (event.kind === 'connection' && event.connection) {
      if (event.event === 'connection:close') {
        delete state.connections[event.connection];
      } else {
        state.connections[event.connection] = {
          actor: event.actor || '',
          room: event.room || '',
          status: event.outcome || String(event.event || '').split(':').pop()
        };
      }
    }
    if (event.kind !== 'state') return state;
    var appKey = (event.appId || 'unknown') + ':' + (event.channel || 'default');
    var appState = record(state.apps[appKey]);
    var data = record(event.data);
    var payload = record(data.payload);
    var payloadType = event.messageType || 'unknown';
    var entity = String(payload.id || payload.tokenId || payload.objectId || payload.overlayId || '').slice(0, 80);
    var action = String(payload.action || payload.type || payloadType).toLowerCase();
    if (/(delete|remove|clear)/.test(action) && entity) {
      appState.entities = Object.assign({}, record(appState.entities));
      delete appState.entities[entity];
    } else if (entity) {
      appState.entities = Object.assign({}, record(appState.entities));
      appState.entities[entity] = /(patch|update|move)/.test(action)
        ? merge(appState.entities[entity], payload)
        : payload;
    } else {
      appState.latestByType = Object.assign({}, record(appState.latestByType));
      appState.latestByType[payloadType] = /(patch|update)/.test(action)
        ? merge(appState.latestByType[payloadType], payload)
        : payload;
    }
    appState.lastSequence = Number(data.relaySequence) || Number(event.sequence) || 0;
    state.apps[appKey] = appState;
    return state;
  }

  async function validate(recording) {
    if (
      !recording || recording.schema !== SCHEMA || recording.version !== 1 ||
      recording.sanitized !== true || !Array.isArray(recording.events)
    ) {
      return false;
    }
    return recording.contentHash === await sha256(canonicalJson(recording.events));
  }

  function Player(recording) {
    this.recording = recording;
    this.events = sortedEvents(recording);
    this.index = -1;
    this.state = { connections: {}, apps: {} };
    this.playing = false;
    this.speed = 1;
    this.timer = null;
    this.onChange = null;
    this.onEnd = null;
  }

  Player.prototype.current = function () {
    return this.index >= 0 ? this.events[this.index] : null;
  };

  Player.prototype.snapshot = function () {
    return {
      index: this.index,
      total: this.events.length,
      playing: this.playing,
      event: this.current(),
      state: clone(this.state)
    };
  };

  Player.prototype.emit = function () {
    if (typeof this.onChange === 'function') this.onChange(this.snapshot());
  };

  Player.prototype.seek = function (requestedIndex) {
    this.pause();
    var target = Math.max(-1, Math.min(this.events.length - 1, Math.floor(Number(requestedIndex) || 0)));
    this.state = { connections: {}, apps: {} };
    this.index = -1;
    for (var index = 0; index <= target; index += 1) {
      reduceEvent(this.state, this.events[index]);
      this.index = index;
    }
    this.emit();
    return this.snapshot();
  };

  Player.prototype.step = function (amount) {
    return this.seek(this.index + (Number(amount) || 1));
  };

  Player.prototype.setSpeed = function (speed) {
    this.speed = Math.max(0.25, Math.min(64, Number(speed) || 1));
  };

  Player.prototype.play = function () {
    var self = this;
    if (self.playing || !self.events.length) return;
    if (self.index >= self.events.length - 1) self.seek(-1);
    self.playing = true;
    self.emit();
    function advance() {
      if (!self.playing) return;
      var nextIndex = self.index + 1;
      if (nextIndex >= self.events.length) {
        self.playing = false;
        self.emit();
        if (typeof self.onEnd === 'function') self.onEnd(self.snapshot());
        return;
      }
      var previousOffset = self.index >= 0 ? eventOffset(self.events[self.index]) : eventOffset(self.events[nextIndex]);
      reduceEvent(self.state, self.events[nextIndex]);
      self.index = nextIndex;
      self.emit();
      var following = self.events[nextIndex + 1];
      if (!following) {
        self.timer = root.setTimeout(advance, 0);
        return;
      }
      var delay = Math.max(0, (eventOffset(following) - Math.max(previousOffset, eventOffset(self.events[nextIndex]))) / self.speed);
      self.timer = root.setTimeout(advance, Math.min(2147483647, delay));
    }
    advance();
  };

  Player.prototype.pause = function () {
    this.playing = false;
    if (this.timer !== null) root.clearTimeout(this.timer);
    this.timer = null;
    this.emit();
  };

  Player.prototype.dispose = function () {
    this.pause();
    this.onChange = null;
    this.onEnd = null;
  };

  async function create(recording) {
    if (!await validate(recording)) throw new Error('Hendelsesfilen er ugyldig eller har blitt endret');
    return new Player(recording);
  }

  root.VellumReproducibleEventPlayer = {
    schema: SCHEMA,
    canonicalJson: canonicalJson,
    validate: validate,
    create: create,
    reduceEvent: reduceEvent
  };
})(window);
