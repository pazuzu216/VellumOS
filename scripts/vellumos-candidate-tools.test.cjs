'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sameBytes } = require('./vellumos-candidate-general-lifecycle.cjs');

test('candidate byte verification accepts identical 2 MiB files', () => {
  const original = Buffer.alloc(2 * 1024 * 1024, 71);
  sameBytes(Buffer.from(original), original, 'neutral file');
});

test('candidate byte verification detects one changed byte without rendering a giant diff', () => {
  const original = Buffer.alloc(2 * 1024 * 1024, 71);
  const changed = Buffer.from(original);
  changed[changed.length - 1] ^= 1;
  assert.throws(() => sameBytes(changed, original, 'neutral file'), error => {
    assert.match(error.message, /SHA-256/);
    assert.ok(error.message.length < 400);
    return true;
  });
});

test('candidate byte verification detects a truncated file', () => {
  assert.throws(() => sameBytes(Buffer.from('ab'), Buffer.from('abc'), 'neutral file'), /byte count/);
});
