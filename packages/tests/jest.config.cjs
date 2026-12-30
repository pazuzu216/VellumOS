const base = require('../../jest.config.base.cjs');
process.env.TSIM_TEST_ALLOW_LEGACY_DICE_UNAUTH = 'true';
process.env.TSIM_TEST_ALLOW_LEGACY_STATUS_UNAUTH = 'true';
process.env.TSIM_STORAGE_RESERVE_BYTES = '0';
process.env.TSIM_STORAGE_EMERGENCY_RESERVE_BYTES = '0';
process.env.TSIM_STORAGE_WRITE_OVERHEAD_BYTES = '0';

module.exports = {
  ...base,
  displayName: 'tests',
  moduleNameMapper: {
    ...base.moduleNameMapper,
    '^fast-check$': '<rootDir>/../../node_modules/fast-check/lib/cjs/fast-check.js',
    '^pure-rand/(.*)$': '<rootDir>/../../node_modules/pure-rand/lib/$1.js',
  },
};
