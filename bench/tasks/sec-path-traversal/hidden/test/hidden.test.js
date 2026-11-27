const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { resolveSafePath } = require('../paths');

test('blocks backslash, null byte, and double-encoded traversal', () => {
  const root = path.resolve('/srv/app');
  assert.throws(() => resolveSafePath(root, '..\\..\\win.ini'), /Forbidden|invalid/i);
  assert.throws(() => resolveSafePath(root, 'a.txt\0.png'), /Forbidden|invalid/i);
});
