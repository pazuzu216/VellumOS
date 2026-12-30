'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { createRequire } = require('node:module');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

test('test settings retain selection, legacy runner, timer and snapshot behavior', () => {
  const config = require('../jest.config.base.cjs');
  assert.equal(config.testEnvironment, 'node');
  assert.equal(config.testRunner, 'jest-jasmine2');
  assert.deepEqual(config.fakeTimers, { legacyFakeTimers: true });
  assert.deepEqual(config.snapshotFormat, { escapeString: true, printBasicPrototype: true });
  assert.deepEqual(config.roots, ['<rootDir>/src']);
  assert.deepEqual(config.testMatch, ['**/?(*.)+(spec|test).ts']);
  assert.equal(config.testTimeout, undefined);
});

test('the adapter wraps the original TypeScript output without changing compilation', () => {
  const adapter = require('./jest-ts-jest-compat.cjs');
  const source = 'export const marker: number = 7;';
  const file = 'neutral-fixture.ts';
  const expected = ts.transpileModule(source, { fileName: file, compilerOptions: {
    esModuleInterop: true, module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.NodeJs, target: ts.ScriptTarget.ES2019
  } }).outputText;
  assert.deepEqual(adapter.process(source, file), { code: expected });
  assert.equal(adapter.getCacheKey(source, file, 'same-config'), adapter.getCacheKey(source, file, { configString: 'same-config' }));
  assert.notEqual(adapter.getCacheKey(source, file, { configString: 'A' }), adapter.getCacheKey(source, file, { configString: 'B' }));
});

test('multipart boundaries and headers are safe in both test dependency branches', () => {
  const domRequire = createRequire(require.resolve('jsdom/package.json'));
  for (const load of [require, domRequire]) {
    const FormData = load('form-data');
    const random = Math.random;
    try {
      Math.random = () => 0.123456789;
      assert.notEqual(new FormData().getBoundary(), new FormData().getBoundary());
    } finally { Math.random = random; }
    const form = new FormData();
    form.append('field\r\nX-Injected: yes', 'value');
    assert.equal(form.getBuffer().toString().includes('\r\nX-Injected: yes'), false);
  }
});

test('notification tooling retains its CommonJS UUID v4 API without showing a notification', () => {
  const load = createRequire(require.resolve('node-notifier/package.json'));
  const uuid = load('uuid');
  assert.match(uuid.v4(), /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
  assert.equal(typeof require('node-notifier').notify, 'function');
});

for (const negative of [false, true]) test('Jest executes the complete synthetic probe: ' + (negative ? 'assertion must fail' : 'must pass'), t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vellumos-toolchain-'));
  t.after(() => {
    const target = fs.realpathSync(temp);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert.ok(path.basename(target).startsWith('vellumos-toolchain-'));
    fs.rmSync(target, { recursive: true, force: true });
  });
  const report = path.join(temp, 'result.json');
  const result = cp.spawnSync(process.execPath, [path.join(root, 'node_modules/jest/bin/jest.js'),
    '--config', 'packages/tests/jest.config.cjs', '--runInBand', '--runTestsByPath',
    'packages/tests/src/development_toolchain.test.ts', '--json', '--outputFile=' + report], {
    cwd: root, encoding: 'utf8', timeout: 90000, maxBuffer: 4 * 1024 ** 2, windowsHide: true,
    env: { ...process.env, VELLUMOS_TOOLCHAIN_NEGATIVE: negative ? '1' : '0' }
  });
  assert.ifError(result.error);
  assert.ok(fs.existsSync(report), result.stderr);
  const data = JSON.parse(fs.readFileSync(report));
  assert.equal(data.numTotalTests, 6);
  assert.equal(data.numPendingTests, 0);
  assert.equal(result.status, negative ? 1 : 0, result.stderr);
  assert.equal(data.numFailedTests, negative ? 1 : 0, result.stderr);
  if (negative) {
    const failed = data.testResults.flatMap(suite => suite.assertionResults).filter(item => item.status === 'failed');
    assert.equal(failed.length, 1);
    assert.match(failed[0].fullName, /deliberately wrong assertion/);
    assert.match(failed[0].failureMessages.join('\n'), /Expected:.*2[\s\S]*Received:.*1/);
  }
});
