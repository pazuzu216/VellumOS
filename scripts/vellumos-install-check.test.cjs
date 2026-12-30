'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assess } = require('./vellumos-install-check.cjs');

const complete = { platform: 'win32', arch: 'x64', node: 'v22.23.4', npm: '10.8.1', python: '3.12.0', compiler: true, msbuild: true, sdk: '10.0.26100.0' };
test('accepts the toolchain used by the independent Windows installation', () => {
  assert.equal(assess(complete).ok, true);
});
for (const [field, value] of Object.entries({ platform: 'linux', arch: 'arm64', node: 'v18.20.0', npm: '11.0.0', python: '3.7.9', compiler: false, msbuild: false, sdk: undefined })) {
  test('rejects missing or unsupported prerequisite: ' + field, () => {
    assert.equal(assess({ ...complete, [field]: value }).ok, false);
  });
}
