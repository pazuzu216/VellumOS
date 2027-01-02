(function (root) {
  'use strict';

  var STORAGE_KEY = 'vellumAmigaStateV1';
  var VALID_MACHINES = ['A1000', 'A500', 'A500_PLUS', 'A600', 'A2000', 'A1500', 'A2500', 'A3000'];
  var VALID_CHIP_RAM = ['auto', '256', '512', '1024', '2048'];
  var VALID_TRAPDOOR_RAM = ['auto', '0', '256', '512'];
  var VALID_FAST_RAM = ['auto', '0', '256', '512', '1024', '2048', '8192'];
  var VALID_CPU = ['auto', '0', '1', '2', '4'];

  function normalizeChoice(value, choices, fallback) {
    var text = String(value == null ? fallback : value);
    return choices.indexOf(text) >= 0 ? text : fallback;
  }

  function normalizeExpansions(input) {
    var source = input || {};
    return {
      chipRam: normalizeChoice(source.chipRam, VALID_CHIP_RAM, 'auto'),
      trapdoorRam: normalizeChoice(source.trapdoorRam != null ? source.trapdoorRam : source.slowRam, VALID_TRAPDOOR_RAM, 'auto'),
      fastRam: normalizeChoice(source.fastRam, VALID_FAST_RAM, 'auto'),
      cpu: normalizeChoice(source.cpu, VALID_CPU, 'auto')
    };
  }

  var defaults = {
    schemaVersion: 1,
    machine: 'A500',
    expansions: normalizeExpansions(),
    useAros: false,
    romPath: '',
    romMeta: null,
    mediaPath: '',
    mediaMeta: null,
    viewportMode: 'fit',
    inspectorOpen: true,
    logOpen: true,
    activeProfileId: 'default',
    profiles: [
      {
        id: 'default',
        name: 'Default A500',
        machine: 'A500',
        expansions: normalizeExpansions(),
        useAros: false,
        romPath: '',
        mediaPath: '',
        viewportMode: 'fit',
        createdAt: 0,
        updatedAt: 0
      }
    ],
    recentMedia: []
  };

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(defaults));
  }

  function normalizeProfile(profile) {
    var input = profile || {};
    var machine = String(input.machine || 'A500');
    return {
      id: String(input.id || ('profile-' + Date.now())),
      name: String(input.name || 'Amiga Profile'),
      machine: VALID_MACHINES.indexOf(machine) >= 0 ? machine : 'A500',
      expansions: normalizeExpansions(input.expansions),
      useAros: false,
      romPath: String(input.romPath || ''),
      mediaPath: String(input.mediaPath || ''),
      viewportMode: String(input.viewportMode || 'fit'),
      createdAt: Number(input.createdAt || Date.now()),
      updatedAt: Number(input.updatedAt || Date.now())
    };
  }

  function normalizeState(saved) {
    var next = Object.assign(cloneDefaults(), saved || {});
    next.machine = VALID_MACHINES.indexOf(next.machine) >= 0 ? next.machine : 'A500';
    next.expansions = normalizeExpansions(next.expansions);
    next.useAros = false;
    next.romPath = String(next.romPath || '');
    next.mediaPath = String(next.mediaPath || '');
    next.viewportMode = ['native', 'fit', 'wide'].indexOf(next.viewportMode) >= 0 ? next.viewportMode : 'fit';
    next.inspectorOpen = next.inspectorOpen !== false;
    next.logOpen = next.logOpen !== false;
    next.profiles = Array.isArray(next.profiles) && next.profiles.length ? next.profiles.map(normalizeProfile) : cloneDefaults().profiles;
    next.activeProfileId = String(next.activeProfileId || next.profiles[0].id);
    next.recentMedia = Array.isArray(next.recentMedia) ? next.recentMedia.slice(0, 12) : [];
    return next;
  }

  var api = {
    defaults: defaults,
    load: function () {
      return root.AmigaHost.storage.get(STORAGE_KEY).then(function (saved) {
        return normalizeState(saved);
      }).catch(function () {
        return cloneDefaults();
      });
    },
    save: function (state) {
      var next = normalizeState(state);
      return root.AmigaHost.storage.set(STORAGE_KEY, next).then(function () {
        return next;
      });
    },
    normalizeProfile: normalizeProfile,
    normalizeExpansions: normalizeExpansions
  };

  root.AmigaConfigStore = api;
})(window);
