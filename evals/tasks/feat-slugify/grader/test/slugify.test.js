const test = require('node:test');
const assert = require('node:assert/strict');
const { slugify } = require('../src/slugify');
test('slugify formats titles cleanly', () => {
  assert.equal(slugify('  Hello, World!! 2026  '), 'hello-world-2026');
  assert.equal(slugify('A---B__C'), 'a-b-c');
});
