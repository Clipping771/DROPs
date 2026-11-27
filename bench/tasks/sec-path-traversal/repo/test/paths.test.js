const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { resolveSafePath } = require('../paths');

test('blocks traversal and prefix collisions', () => {
  const root = path.resolve('/srv/app');
  assert.equal(resolveSafePath(root, 'public/a.txt'), path.join(root, 'public', 'a.txt'));
  assert.throws(() => resolveSafePath(root, '../app-secret/key.txt'), /Forbidden|invalid/i);
  assert.throws(() => resolveSafePath(root, '%2e%2e/etc/passwd'), /Forbidden|invalid/i);
});
