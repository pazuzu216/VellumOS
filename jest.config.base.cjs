const tsTransform = require.resolve('./scripts/jest-ts-jest-compat.cjs');

module.exports = {
  testEnvironment: 'node',
  testRunner: 'jest-jasmine2',
  fakeTimers: { legacyFakeTimers: true },
  snapshotFormat: { escapeString: true, printBasicPrototype: true },
  roots: ['<rootDir>/src'],
  testMatch: ['**/?(*.)+(spec|test).ts'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'json'],
  moduleNameMapper: {
    '^@shared/(.*)$': '<rootDir>/../shared/src/$1',
    '^@tsim/server/(.*)$': '<rootDir>/../server/src/$1'
  },
  // parse5 8 and its entities dependency ship ESM; Jest 29 runs CommonJS.
  transformIgnorePatterns: ['[/\\\\]node_modules[/\\\\](?!parse5[/\\\\]|entities[/\\\\])'],
  transform: {
    '[/\\\\](parse5|entities)[/\\\\].+\\.js$': tsTransform,
    '^.+\\.(ts|tsx)$': tsTransform
  },
  coverageDirectory: '<rootDir>/coverage'
};
