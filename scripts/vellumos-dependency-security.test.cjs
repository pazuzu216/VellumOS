'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '..');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
const versions = { 'body-parser': '1.20.9', compression: '1.8.2', dompurify: '3.5.2', ws: '8.23.4',
  express: '4.22.3', multer: '2.5.0', 'proxy-addr': '2.0.8', qs: '6.16.2' };
const runtime = path.resolve(process.env.VELLUMOS_DEPENDENCY_TEST_ROOT || root);
const serverPackage = path.join(runtime, 'packages/server/package.json');
const load = createRequire(fs.existsSync(serverPackage) ? serverPackage : path.join(runtime, 'package.json'));
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

test('all locked copies of reviewed production dependencies use fixed versions', () => {
  for (const [name, version] of Object.entries(versions)) {
    const copies = Object.entries(lock.packages).filter(([location]) => location.endsWith('node_modules/' + name));
    assert.ok(copies.length, 'Missing ' + name);
    for (const [location, entry] of copies) assert.equal(entry.version, version, location);
  }
});

test('runtime checks exercise the reviewed versions, not stale installed packages', () => {
  for (const [name, version] of Object.entries(versions)) {
    let folder = path.dirname(load.resolve(name));
    while (!fs.existsSync(path.join(folder, 'package.json'))) {
      const parent = path.dirname(folder);
      assert.notEqual(parent, folder, name);
      folder = parent;
    }
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder, 'package.json'))).version, version, name);
  }
});

test('qs safely handles non-callable toString in comma arrays', () => {
  assert.doesNotThrow(() => load('qs').stringify({ a: [{ toString: 'x' }] }, { arrayFormat: 'comma' }));
});

test('patched HTTP middleware preserves JSON, forms, compression and byte-exact multipart uploads', async t => {
  const express = load('express');
  const multer = load('multer');
  const app = express();
  app.use(load('compression')({ threshold: 0 }));
  app.use(express.json({ limit: '3mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.post('/body', (req, res) => res.json(req.body));
  app.get('/compressed', (req, res) => res.type('text').send('verified response '.repeat(1024)));
  app.post('/upload', multer({ limits: { fileSize: 3 * 1024 ** 2 } }).single('file'), (req, res) =>
    res.json({ bytes: req.file.size, sha256: digest(req.file.buffer) }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (route, options) => fetch(origin + route, { ...options, signal: AbortSignal.timeout(10000) });
  const body = { title: 'Neutral document', tags: ['one', 'two'] };
  assert.deepEqual(await (await request('/body', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(), body);
  assert.deepEqual(await (await request('/body', { method: 'POST', body: new URLSearchParams({ 'title': 'A file', 'tags[0]': 'one' }) })).json(), { title: 'A file', tags: ['one'] });
  const compressed = await request('/compressed', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.equal(await compressed.text(), 'verified response '.repeat(1024));
  for (const size of [33054, 2 * 1024 ** 2]) {
    const bytes = Buffer.alloc(size, 0xa7);
    const form = new FormData();
    form.append('file', new Blob([bytes]), 'neutral.bin');
    const response = await request('/upload', { method: 'POST', body: form });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { bytes: size, sha256: digest(bytes) });
  }
});
