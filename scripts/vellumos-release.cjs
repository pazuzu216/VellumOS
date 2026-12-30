'use strict';
const { verifyCandidate } = require('./vellumos-release-lib.cjs');
const [action, root = '--root=.'] = process.argv.slice(2);
if (action !== 'verify' || !root.startsWith('--root=')) throw Error('Usage: verify --root=directory');
console.log(JSON.stringify(verifyCandidate(root.slice(7))));
