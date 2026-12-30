'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

module.exports = async function updateFixture({ root, runtime, backendURL }) {
  const scope = '/sheet/4/coc/225/';
  const desktop = path.join(root, 'packages/server/legacy', scope);
  const variants = [];
  // Generate immutable candidate fixtures before opening the test browser.
  // Only a neutral document marker changes; the worker and verifier stay real.
  for (const marker of ['accepted', 'rejected']) {
    const fixtureRoot = path.join(runtime, 'update-' + marker);
    const fixtureDesktop = path.join(fixtureRoot, 'packages/server/legacy', scope);
    fs.mkdirSync(path.join(fixtureRoot, 'scripts'), { recursive: true });
    fs.cpSync(desktop, fixtureDesktop, { recursive: true });
    const script = path.join(fixtureRoot, 'scripts/generate-vellumos-build.cjs');
    fs.copyFileSync(path.join(root, 'scripts/generate-vellumos-build.cjs'), script);
    const index = path.join(fixtureDesktop, 'index.html');
    fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('<html ', '<html data-release-fixture="' + marker + '" '));
    const artifacts = require(script).computeBuildArtifacts();
    variants.push({ marker, id: artifacts.buildData.id, index: artifacts.versionedIndex, build: artifacts.generatedSource });
  }
  assert.notEqual(variants[0].id, variants[1].id);
  let stage = -1, rejectedRequests = 0;
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://fixture.invalid').pathname;
    const variant = variants[stage];
    let body, type;
    if (variant && pathname === scope + 'js/generated/vellum-build.js') { body = variant.build; type = 'text/javascript'; }
    if (variant && (pathname === scope || pathname === scope + 'index.html')) {
      body = variant.index; type = 'text/html';
      if (stage === 1) { body += '\n<!-- injected transfer corruption -->'; rejectedRequests++; }
    }
    if (body !== undefined) {
      res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(body);
    }
    const target = new URL(req.url, backendURL);
    const upstream = http.request(target, { method: req.method, headers: { ...req.headers, host: target.host } }, response => {
      res.writeHead(response.statusCode, response.headers); response.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('Isolated test upstream unavailable'); });
    req.on('aborted', () => upstream.destroy());
    req.pipe(upstream);
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.on('upgrade', (req, socket, head) => {
    const target = new URL(req.url, backendURL);
    const upstream = http.request(target, { headers: { ...req.headers, host: target.host } });
    upstream.on('upgrade', (response, upstreamSocket, upstreamHead) => {
      sockets.add(upstreamSocket); upstreamSocket.on('close', () => sockets.delete(upstreamSocket));
      socket.write('HTTP/1.1 101 Switching Protocols\r\n' + Object.entries(response.headers)
        .map(([name, value]) => name + ': ' + value).join('\r\n') + '\r\n\r\n');
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      socket.pipe(upstreamSocket); upstreamSocket.pipe(socket);
      socket.on('error', () => upstreamSocket.destroy());
      upstreamSocket.on('error', () => socket.destroy());
    });
    upstream.on('error', () => socket.destroy());
    upstream.on('response', () => socket.destroy());
    upstream.end();
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    variants: variants.map(({ id, marker, index, build }) => ({ id, marker,
      sha256: crypto.createHash('sha256').update(index).update(build).digest('hex') })),
    next: () => { assert.ok(stage < 1); stage++; },
    rejectedRequests: () => rejectedRequests,
    close: async () => {
      const closed = new Promise(resolve => server.close(resolve));
      for (const socket of sockets) socket.destroy();
      await closed;
    }
  };
};
