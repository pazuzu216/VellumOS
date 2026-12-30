#!/usr/bin/env node

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const repoRoot = path.resolve(__dirname, '..');
const vellumRoot = path.join(repoRoot, 'packages/server/legacy/sheet/4/coc/225');
const indexPath = path.join(vellumRoot, 'index.html');
const serviceWorkerPath = path.join(vellumRoot, 'sw.js');
const generatedRelativePath = 'js/generated/vellum-build.js';
const generatedPath = path.join(vellumRoot, generatedRelativePath);
const schemaVersion = 2;
const releaseVersion = '2.25.43';
const productionAssetRoots = [
  'assets',
  'css',
  'icons',
  'js',
  'test-apps',
  'theme-presets',
];

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function normalizeTextLineEndings(value) {
  return String(value || '').replace(/\r\n?/g, '\n');
}

function normalizeTextAssetContent(value) {
  return normalizeTextLineEndings(String(value || '').replace(/^\uFEFF/, ''));
}

function isTextAssetPath(relativePath) {
  const assetPath = String(relativePath || '').replace(/\\/g, '/');
  return /\.(?:cjs|css|csv|frag|glsl|html?|js|json|map|md|mjs|svg|txt|vert|webmanifest|xml)(?:\.br)?$/i.test(assetPath)
    || /(?:^|\/)(?:[^/]*\.)?(?:license|notice|copying)$/i.test(assetPath);
}

function canonicalizeAssetSource(relativePath, source) {
  let canonicalSource = Buffer.isBuffer(source) ? source : Buffer.from(source);
  if (/\.json\.br$/i.test(relativePath)) {
    canonicalSource = zlib.brotliDecompressSync(canonicalSource);
  }
  if (isTextAssetPath(relativePath)) {
    return Buffer.from(normalizeTextAssetContent(canonicalSource.toString('utf8')), 'utf8');
  }
  return canonicalSource;
}

function hashAssetSource(relativePath, source) {
  return sha256(canonicalizeAssetSource(relativePath, source));
}

function hashServedAsset(relativePath) {
  return hashAssetSource(relativePath, fs.readFileSync(path.join(vellumRoot, relativePath)));
}

function splitReference(reference) {
  const raw = String(reference || '');
  const hashIndex = raw.indexOf('#');
  const fragment = hashIndex >= 0 ? raw.slice(hashIndex) : '';
  const withoutFragment = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const queryIndex = withoutFragment.indexOf('?');
  return {
    pathname: queryIndex >= 0 ? withoutFragment.slice(0, queryIndex) : withoutFragment,
    query: queryIndex >= 0 ? withoutFragment.slice(queryIndex + 1) : '',
    fragment,
  };
}

function referenceToRelativePath(reference) {
  const parts = splitReference(reference);
  const pathname = parts.pathname.replace(/&amp;/g, '&');
  if (!pathname || /^(?:[a-z]+:|\/\/|#)/i.test(pathname)) return null;
  if (pathname.startsWith('/')) return null;

  let decodedPath = pathname;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch (_) {
    // Keep the literal path when it is not URI encoded correctly.
  }
  decodedPath = decodedPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!decodedPath || decodedPath === '.') return 'index.html';

  const absolutePath = path.resolve(vellumRoot, decodedPath);
  const relativePath = path.relative(vellumRoot, absolutePath).replace(/\\/g, '/');
  if (!relativePath || relativePath.startsWith('../') || path.isAbsolute(relativePath)) return null;
  return relativePath;
}

function replaceVersionParameter(reference, version) {
  const parts = splitReference(reference);
  const queryParts = parts.query
    ? parts.query.split('&').filter(Boolean).filter((entry) => {
        const key = entry.split('=', 1)[0].toLowerCase();
        return key !== 'v' && key !== 'build';
      })
    : [];
  if (version) queryParts.push('v=' + encodeURIComponent(version));
  return parts.pathname + (queryParts.length ? '?' + queryParts.join('&') : '') + parts.fragment;
}

function rewriteLocalTags(html, rewriteReference) {
  const tagReferencePattern = /(<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*)(["'])([^"']+)\2/gi;
  return html.replace(tagReferencePattern, (full, prefix, quote, reference) => {
    const relativePath = referenceToRelativePath(reference);
    if (!relativePath && relativePath !== 'index.html') return full;
    const rewritten = rewriteReference(reference, relativePath);
    return prefix + quote + rewritten + quote;
  });
}

function normalizeIndexVersions(indexSource) {
  return rewriteLocalTags(indexSource, (reference) => replaceVersionParameter(reference, ''));
}

function extractPrecacheReferences(serviceWorkerSource) {
  const match = serviceWorkerSource.match(/const\s+urlsToCache\s*=\s*\[([\s\S]*?)\n\s*\];/);
  if (!match) throw new Error('Could not find urlsToCache in VellumOS sw.js');

  const references = [];
  const stringPattern = /(['"])(.*?)\1/g;
  let stringMatch;
  while ((stringMatch = stringPattern.exec(match[1])) !== null) {
    references.push(stringMatch[2]);
  }
  return references;
}

function extractIndexReferences(indexSource) {
  const references = [];
  rewriteLocalTags(indexSource, (reference, relativePath) => {
    references.push({ reference, relativePath });
    return reference;
  });
  return references;
}

function fileExists(relativePath) {
  if (relativePath === 'index.html') return true;
  try {
    return fs.statSync(path.join(vellumRoot, relativePath)).isFile();
  } catch (_) {
    return false;
  }
}

function discoverProductionAssets() {
  const discovered = [];

  function walk(absoluteDir) {
    fs.readdirSync(absoluteDir, { withFileTypes: true }).forEach((entry) => {
      const absolutePath = path.join(absoluteDir, entry.name);
      if (entry.isDirectory()) {
        walk(absolutePath);
        return;
      }
      if (!entry.isFile()) return;
      discovered.push(path.relative(vellumRoot, absolutePath).replace(/\\/g, '/'));
    });
  }

  productionAssetRoots.forEach((relativeRoot) => {
    const absoluteRoot = path.join(vellumRoot, relativeRoot);
    if (fs.existsSync(absoluteRoot)) walk(absoluteRoot);
  });

  return discovered;
}

function computeBuildArtifacts() {
  const indexSource = normalizeTextAssetContent(fs.readFileSync(indexPath, 'utf8'));
  const normalizedIndex = normalizeIndexVersions(indexSource);
  const serviceWorkerSource = normalizeTextAssetContent(fs.readFileSync(serviceWorkerPath, 'utf8'));
  const precacheSource = extractPrecacheReferences(serviceWorkerSource);
  const indexReferences = extractIndexReferences(normalizedIndex);
  const requestedPaths = new Set(['index.html', 'sw.js']);

  discoverProductionAssets().forEach((relativePath) => requestedPaths.add(relativePath));

  indexReferences.forEach(({ relativePath }) => requestedPaths.add(relativePath));
  precacheSource.forEach((reference) => {
    const relativePath = referenceToRelativePath(reference);
    if (relativePath) requestedPaths.add(relativePath);
  });
  requestedPaths.delete(generatedRelativePath);

  const assets = {};
  const missing = [];
  Array.from(requestedPaths).sort().forEach((relativePath) => {
    if (relativePath === 'index.html') {
      assets[relativePath] = sha256(normalizedIndex);
      return;
    }
    if (!fileExists(relativePath)) {
      missing.push(relativePath);
      return;
    }
    assets[relativePath] = hashServedAsset(relativePath);
  });

  const generatorHash = hashAssetSource(path.basename(__filename), fs.readFileSync(__filename));
  const buildInput = Object.keys(assets).sort().map((relativePath) => relativePath + ':' + assets[relativePath]);
  buildInput.push('@generator:' + generatorHash);
  buildInput.push('@schema:' + schemaVersion);
  const buildId = sha256(buildInput.join('\n')).slice(0, 16);

  const precache = [];
  const seenPrecache = new Set();
  precacheSource.forEach((reference) => {
    const relativePath = referenceToRelativePath(reference);
    if (!relativePath || (relativePath !== generatedRelativePath && !fileExists(relativePath))) return;
    if (seenPrecache.has(reference)) return;
    seenPrecache.add(reference);
    precache.push(reference);
  });
  const generatedPrecacheReference = './' + generatedRelativePath;
  if (!seenPrecache.has(generatedPrecacheReference)) precache.push(generatedPrecacheReference);

  const generatedVersion = buildId;
  const versionedIndex = rewriteLocalTags(normalizedIndex, (reference, relativePath) => {
    const digest = relativePath === generatedRelativePath ? generatedVersion : assets[relativePath];
    if (!digest) return reference;
    return replaceVersionParameter(reference, digest.slice(0, 12));
  });
  const integrity = Object.assign({}, assets, {
    'index.html': sha256(versionedIndex),
  });
  const transactionAssets = new Set(['index.html', generatedRelativePath]);
  precache.forEach((reference) => {
    const relativePath = referenceToRelativePath(reference);
    if (relativePath) transactionAssets.add(relativePath);
  });
  indexReferences.forEach(({ relativePath }) => {
    if (relativePath) transactionAssets.add(relativePath);
  });
  const buildData = {
    schema: schemaVersion,
    id: buildId,
    version: releaseVersion,
    buildVersion: 'build-' + buildId,
    cacheMode: 'transactional-v1',
    assets,
    integrity,
    precache,
    transactionAssets: Array.from(transactionAssets)
      .filter((relativePath) => relativePath === generatedRelativePath || !!integrity[relativePath])
      .sort(),
    missing,
  };
  const generatedSource = renderGeneratedBuild(buildData);

  return {
    buildData,
    generatedSource,
    indexSource,
    versionedIndex,
  };
}

function renderGeneratedBuild(buildData) {
  const serialized = JSON.stringify(buildData, null, 2);
  return `/* Generated by scripts/generate-vellumos-build.cjs. Do not edit. */
(function (root) {
  'use strict';

  var build = ${serialized};

  build.assetUrl = function (value) {
    var raw = String(value || '');
    if (!raw || /^(?:[a-z]+:|\\/\\/|#)/i.test(raw)) return raw;
    var hashIndex = raw.indexOf('#');
    var fragment = hashIndex >= 0 ? raw.slice(hashIndex) : '';
    var withoutFragment = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
    var queryIndex = withoutFragment.indexOf('?');
    var pathname = queryIndex >= 0 ? withoutFragment.slice(0, queryIndex) : withoutFragment;
    var query = queryIndex >= 0 ? withoutFragment.slice(queryIndex + 1) : '';
    var key = pathname.replace(/^\\.\\//, '').replace(/^\\//, '');
    var digest = build.assets[key];
    if (!digest) return raw;
    var entries = query ? query.split('&').filter(Boolean) : [];
    entries = entries.filter(function (entry) {
      var name = entry.split('=', 1)[0].toLowerCase();
      return name !== 'v' && name !== 'build';
    });
    entries.push('v=' + encodeURIComponent(digest.slice(0, 12)));
    return pathname + '?' + entries.join('&') + fragment;
  };

  root.VELLUM_BUILD = Object.freeze(build);
})(typeof self !== 'undefined' ? self : globalThis);
`;
}

function writeIfChanged(filePath, expectedContent) {
  let currentContent = '';
  try {
    currentContent = fs.readFileSync(filePath, 'utf8');
  } catch (_) {
    // The generated file does not exist yet.
  }
  if (normalizeTextLineEndings(currentContent) === normalizeTextLineEndings(expectedContent)) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, expectedContent, 'utf8');
  return true;
}

function run(argv) {
  const checkOnly = argv.includes('--check');
  const artifacts = computeBuildArtifacts();
  const generatedCurrent = fs.existsSync(generatedPath) ? fs.readFileSync(generatedPath, 'utf8') : '';
  const generatedMatches = normalizeTextLineEndings(generatedCurrent) === artifacts.generatedSource;
  const indexMatches = artifacts.indexSource === artifacts.versionedIndex;

  if (checkOnly) {
    if (!generatedMatches || !indexMatches) {
      if (!generatedMatches) console.error('VellumOS build manifest is stale: ' + path.relative(repoRoot, generatedPath));
      if (!indexMatches) console.error('VellumOS asset hashes are stale: ' + path.relative(repoRoot, indexPath));
      console.error('Run: npm run vellumos:build');
      return 1;
    }
    console.log('VellumOS build manifest is current: ' + artifacts.buildData.id);
    return 0;
  }

  const generatedChanged = writeIfChanged(generatedPath, artifacts.generatedSource);
  const indexChanged = writeIfChanged(indexPath, artifacts.versionedIndex);
  console.log('VellumOS build ' + artifacts.buildData.id +
    ' (' + Object.keys(artifacts.buildData.assets).length + ' hashed assets, ' +
    artifacts.buildData.precache.length + ' precache entries, ' +
    artifacts.buildData.missing.length + ' missing source entries)');
  if (generatedChanged || indexChanged) {
    console.log('Updated: ' + [
      generatedChanged ? path.relative(repoRoot, generatedPath) : '',
      indexChanged ? path.relative(repoRoot, indexPath) : '',
    ].filter(Boolean).join(', '));
  }
  return 0;
}

if (require.main === module) {
  process.exitCode = run(process.argv.slice(2));
}

module.exports = {
  canonicalizeAssetSource,
  computeBuildArtifacts,
  hashAssetSource,
  isTextAssetPath,
  normalizeIndexVersions,
  normalizeTextAssetContent,
  normalizeTextLineEndings,
  referenceToRelativePath,
  replaceVersionParameter,
  run,
};
