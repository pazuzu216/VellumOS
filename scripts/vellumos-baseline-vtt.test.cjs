'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assertRollRows, readStartingMap } = require('./vellumos-baseline-vtt.cjs');

test('only the startup poll retries a map document replaced during evaluation', async () => {
  const ready = { ready: true, identity: { login: 'alice' } };
  let reads = 0;
  const read = async () => {
    if (++reads === 1) throw new Error('locator.evaluate: Execution context was destroyed, most likely because of a navigation\nCall log:');
    return ready;
  };
  assert.equal(await readStartingMap(read), null);
  assert.equal(reads, 1);
  assert.equal(await readStartingMap(read), ready);
});

test('map errors, ambiguous frames and read deadlines remain fatal during startup', async () => {
  for (const text of ['locator.evaluate: Error: app failure', 'locator.evaluate: strict mode violation',
    'Map observation exceeded 10000 ms', 'locator.evaluate: Target page, context or browser has been closed']) {
    const error = new Error(text);
    await assert.rejects(readStartingMap(async () => { throw error; }), e => e === error);
  }
});

test('ordinary dice comparison rejects missing clients, mismatched or nonnumeric results', () => {
  assertRollRows(Array(5).fill(' 2d6+3 = 9'));
  assert.throws(() => assertRollRows(Array(4).fill(' 2d6+3 = 9')), /five/);
  assert.throws(() => assertRollRows([' = 9', ' = 8', ' = 9', ' = 9', ' = 9']), /match/);
  assert.throws(() => assertRollRows(Array(5).fill('pending')), /numeric/);
});
