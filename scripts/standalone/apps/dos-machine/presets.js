(function (root) {
  'use strict';

  var presets = {
    'dos-app': {
      id: 'dos-app',
      label: 'DOS App',
      shortLabel: 'DOS App',
      description: 'Boots a guided DOS workspace with a startup batch file and the synced Home folder mounted under C:\\SHARED.',
      bootMessage: 'Guided startup batch active'
    },
    'full-machine': {
      id: 'full-machine',
      label: 'Full DOS Machine',
      shortLabel: 'Full Machine',
      description: 'Boots to a plain DOS shell with the synced Home folder already available under C:\\SHARED.',
      bootMessage: 'Plain DOS shell active'
    }
  };

  root.DosMachinePresets = {
    all: function () {
      return Object.keys(presets).map(function (key) { return presets[key]; });
    },
    get: function (presetId) {
      return presets[presetId] || presets['dos-app'];
    }
  };
})(window);
