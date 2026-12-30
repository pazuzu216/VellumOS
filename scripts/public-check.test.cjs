'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkPublicText } = require('./vellumos-release-lib.cjs');

test('reject workstation paths and internal reports without echoing their contents', () => {
  for (const value of ['D:' + ['', 'Users', 'example', 'document'].join('/'), ['Windows', 'VM'].join(' '),
    ['private', 'development'].join(' '), ['source', 'Commit'].join('')]) {
    assert.throws(() => checkPublicText('guide.md', value), { message: 'LOCAL_CONTEXT: guide.md' });
  }
  checkPublicText('guide.md', 'Use localhost for local testing and keep a private backup.');
});
