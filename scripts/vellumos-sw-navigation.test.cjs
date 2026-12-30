'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const crypto = require('node:crypto');

test('cached redirected documents remain usable for navigation without changing verified bytes or headers', async t => {
  const html = '<!doctype html><title>Neutral desktop</title>';
  const csp = "default-src 'self'";
  const server = http.createServer((req, res) => {
    if (req.url === '/desktop/index.html') { res.writeHead(302, { location: '/desktop/' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp }); res.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const scopeUrl = 'http://127.0.0.1:' + server.address().port + '/desktop/';
  const caches = { stores: new Map(), async open(name) {
    if (!this.stores.has(name)) {
      const entries = new Map();
      this.stores.set(name, {
        async match(request) { return entries.get(request.url)?.clone(); },
        async put(request, response) { entries.set(request.url, response.clone()); }
      });
    }
    return this.stores.get(name);
  } };
  const self = {};
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,
    '../packages/server/legacy/sheet/4/coc/225/js/workers/vellum-sw-upgrade.js'), 'utf8'), { self, URL });
  const runtime = self.VellumSwUpgrade.create({
    build: { id: 'neutral-build', integrity: { 'index.html': crypto.createHash('sha256').update(html).digest('hex') } },
    caches, scopeUrl, fetch, crypto: crypto.webcrypto, Request, Response
  });
  const cache = await caches.open('vellumos-neutral-build');
  const redirected = await fetch(scopeUrl + 'index.html');
  assert.equal(redirected.redirected, true, 'The control must contain real HTTP redirect metadata');
  await cache.put(runtime.candidateRequest('neutral-build', 'index.html'), redirected);
  await redirected.arrayBuffer();
  const request = new Request(scopeUrl + '?entry=login');
  const navigation = await runtime.matchPinned(request, 'client', true);
  assert.equal(navigation.response.redirected, false, 'Navigation cannot reuse a redirected response');
  assert.equal(navigation.response.status, 200);
  assert.equal(navigation.response.headers.get('content-security-policy'), csp);
  assert.equal(navigation.response.headers.get('content-type'), 'text/html; charset=utf-8');
  await runtime.verifyResponse(navigation.response.clone(), 'index.html');
  assert.equal(await navigation.response.text(), html);
  const resource = await runtime.matchPinned(request, 'client', false);
  assert.equal(resource.response.redirected, true, 'Non-navigation responses must remain unchanged');
  assert.equal(await resource.response.text(), html);
});
