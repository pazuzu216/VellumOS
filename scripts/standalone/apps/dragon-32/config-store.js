(function (root) {
  'use strict';

  var STORAGE_KEY = 'dragon32StateV1';

  var defaults = {
    viewportMode: 'fit',
    crtMode: 'plain',
    inspectorOpen: true,
    logOpen: true,
    lastCassetteSource: '',
    lastSnapshotSource: '',
    romReady: false,
    lastRomMeta: null
  };

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(defaults));
  }

  root.Dragon32ConfigStore = {
    defaults: defaults,
    load: function () {
      return root.Dragon32Host.storage.get(STORAGE_KEY).then(function (saved) {
        if (!saved || typeof saved !== 'object') return cloneDefaults();
        return Object.assign(cloneDefaults(), saved);
      }).catch(function () {
        return cloneDefaults();
      });
    },
    save: function (state) {
      var next = Object.assign(cloneDefaults(), state || {});
      return root.Dragon32Host.storage.set(STORAGE_KEY, next).then(function () {
        return next;
      });
    }
  };
})(window);
